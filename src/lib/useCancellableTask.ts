/**
 * 本文件提供标签页级可中止异步长任务管理 Hook 与协作式主线程让出工具。
 *
 * 适用于大 JSON 展开、大文件预览解析等可能耗时的前端操作：
 * 1. 通过 `yieldToMain` 分片让出主线程，避免阻塞标签切换、终端输入或关闭标签；
 * 2. 超过阈值后自动暴露「中止」状态，支持用户手动中止或组件卸载时自动中止。
 */

import { useCallback, useEffect, useRef, useState } from "react";

const DEFAULT_CANCEL_DELAY_MS = 1200;

/** 构造标准 AbortError，便于调用方统一区分取消与真实异常。 */
function createAbortError(): DOMException {
  return new DOMException("Task cancelled", "AbortError");
}

/** 判断异常是否属于主动中止。 */
function isAbortError(error: unknown): boolean {
  return (
    (error instanceof DOMException && error.name === "AbortError") ||
    (error instanceof Error && error.name === "AbortError")
  );
}

/**
 * 主动让出浏览器主线程一帧/宏任务，并在已中止时立即抛出 AbortError。
 */
export function yieldToMain(signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(createAbortError());
  }
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(createAbortError());
    };
    const timer = window.setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      if (signal?.aborted) {
        reject(createAbortError());
        return;
      }
      resolve();
    }, 0);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export type TabTaskContext = {
  signal: AbortSignal;
  /** 更新任务进度说明文本（例如已处理节点数）。 */
  reportProgress: (detail: string | null) => void;
};

export type TabTaskRunOptions = {
  label: string;
  /** 经过多少毫秒后显示中止按钮，默认 1200ms。 */
  cancelDelayMs?: number;
};

export type TabTaskState = {
  running: boolean;
  canCancel: boolean;
  label: string;
  progress: string | null;
};

export type TabTaskHandle = TabTaskState & {
  /** 启动一个可中止任务；若已有任务运行中会先自动中止旧任务。 */
  run: <T>(
    executor: (ctx: TabTaskContext) => Promise<T>,
    options: TabTaskRunOptions,
  ) => Promise<{ status: "completed"; value: T } | { status: "cancelled" }>;
  /** 立即中止当前运行中的任务。 */
  cancel: () => void;
};

/**
 * 管理单个标签页内的可中止异步长任务。
 *
 * 组件卸载（例如关闭标签页或切换离开）时自动中止当前任务并清理定时器。
 */
export function useCancellableTask(): TabTaskHandle {
  const [state, setState] = useState<TabTaskState>({
    running: false,
    canCancel: false,
    label: "",
    progress: null,
  });

  const controllerRef = useRef<AbortController | null>(null);
  const cancelTimerRef = useRef<number | null>(null);
  const taskIdRef = useRef(0);

  const clearCancelTimer = useCallback(() => {
    if (cancelTimerRef.current !== null) {
      window.clearTimeout(cancelTimerRef.current);
      cancelTimerRef.current = null;
    }
  }, []);

  const cancel = useCallback(() => {
    taskIdRef.current += 1;
    clearCancelTimer();
    const controller = controllerRef.current;
    controllerRef.current = null;
    controller?.abort();
    setState({
      running: false,
      canCancel: false,
      label: "",
      progress: null,
    });
  }, [clearCancelTimer]);

  useEffect(() => cancel, [cancel]);

  const run = useCallback(
    async <T>(
      executor: (ctx: TabTaskContext) => Promise<T>,
      options: TabTaskRunOptions,
    ): Promise<{ status: "completed"; value: T } | { status: "cancelled" }> => {
      clearCancelTimer();
      controllerRef.current?.abort();

      const currentId = taskIdRef.current + 1;
      taskIdRef.current = currentId;
      const controller = new AbortController();
      controllerRef.current = controller;

      const delay = options.cancelDelayMs ?? DEFAULT_CANCEL_DELAY_MS;
      setState({
        running: true,
        canCancel: delay <= 0,
        label: options.label,
        progress: null,
      });

      if (delay > 0) {
        cancelTimerRef.current = window.setTimeout(() => {
          if (taskIdRef.current !== currentId) return;
          setState((prev) =>
            prev.running ? { ...prev, canCancel: true } : prev,
          );
        }, delay);
      }

      const reportProgress = (detail: string | null) => {
        if (taskIdRef.current !== currentId || controller.signal.aborted) {
          return;
        }
        setState((prev) =>
          prev.running ? { ...prev, progress: detail } : prev,
        );
      };

      try {
        const abortPromise = new Promise<never>((_, reject) => {
          if (controller.signal.aborted) {
            reject(createAbortError());
            return;
          }
          controller.signal.addEventListener(
            "abort",
            () => reject(createAbortError()),
            { once: true },
          );
        });
        const workPromise = executor({
          signal: controller.signal,
          reportProgress,
        });
        // 若任务已中止而底层异步调用晚些才 reject，避免产生未处理的 rejection。
        workPromise.catch(() => {});
        const value = await Promise.race([workPromise, abortPromise]);
        if (taskIdRef.current !== currentId || controller.signal.aborted) {
          return { status: "cancelled" };
        }
        clearCancelTimer();
        controllerRef.current = null;
        setState({
          running: false,
          canCancel: false,
          label: "",
          progress: null,
        });
        return { status: "completed", value };
      } catch (error) {
        if (
          taskIdRef.current !== currentId ||
          controller.signal.aborted ||
          isAbortError(error)
        ) {
          if (taskIdRef.current === currentId) {
            clearCancelTimer();
            controllerRef.current = null;
            setState({
              running: false,
              canCancel: false,
              label: "",
              progress: null,
            });
          }
          return { status: "cancelled" };
        }
        clearCancelTimer();
        controllerRef.current = null;
        setState({
          running: false,
          canCancel: false,
          label: "",
          progress: null,
        });
        throw error;
      }
    },
    [clearCancelTimer],
  );

  return {
    ...state,
    run,
    cancel,
  };
}
