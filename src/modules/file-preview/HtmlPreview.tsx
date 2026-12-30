/**
 * 本文件实现 `.html` / `.htm` 文件的受限沙箱预览。
 *
 * iframe 明确不授予 `allow-same-origin`，防止本地 HTML 脚本触及 Tauri IPC 或父窗口状态。
 */

type Props = {
  content: string;
  filename: string;
};

/** 隔离沙箱 HTML 预览面板。 */
export function HtmlPreview({ content, filename }: Props) {
  return (
    <div className="h-full min-h-0 w-full overflow-hidden bg-white">
      <iframe
        title={`HTML preview - ${filename}`}
        sandbox="allow-scripts"
        srcDoc={content}
        className="block h-full w-full border-0"
      />
    </div>
  );
}
