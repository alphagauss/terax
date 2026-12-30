/**
 * 按智能体配置顺序加载会话工作区指令文件。
 * 经原生安全边界校验授权根、软链逃逸与敏感路径；缺失文件静默跳过，其他错误中止本轮。
 */
import { parseWorkspaceFiles } from "./agentDefinition";
import { native } from "./native";

export type WorkspaceInstruction = { path: string; content: string };

/** 只在实际运行中读取，设置页不推断 cwd 或访问项目文件。 */
export async function readWorkspaceInstructions(
  cwd: string,
  files: readonly string[],
): Promise<WorkspaceInstruction[]> {
  const instructions: WorkspaceInstruction[] = [];
  for (const path of parseWorkspaceFiles(files.join(","))) {
    const result = await native.readWorkspaceInstruction(cwd, path);
    if (result === null) continue;
    if (result.kind !== "text")
      throw new Error(
        `Workspace instruction file is not readable text: ${path}`,
      );
    instructions.push({ path, content: result.content });
  }
  return instructions;
}
