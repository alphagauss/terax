import type { PluginOption } from "vite";

export interface ReactCompilerOptions {
  target?: "17" | "18" | "19";
  compilationMode?: "infer" | "annotation" | "syntax" | "all";
}

export function reactCompiler(options?: ReactCompilerOptions): PluginOption[];
