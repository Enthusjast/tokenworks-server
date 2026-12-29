// 让启用 allowJs 的插件在本地只读取类型，避免 tsc 把共享源码当作自己的编译输出。
interface RenameOptions<Result> {
  platform?: string;
  renameImpl?: (from: string, to: string) => Result;
  wait?: (ms: number) => Result;
}

type SyncOptions = RenameOptions<void>;
type AsyncOptions = RenameOptions<Promise<void>>;

export function renameReplacingSync(from: string, to: string, options?: SyncOptions): void;
export function renameReplacing(from: string, to: string, options?: AsyncOptions): Promise<void>;
export function writeFileAtomicSync(file: string, data: string | Uint8Array, options?: SyncOptions & { mode?: number }): void;
export function writeFileAtomic(file: string, data: string | Uint8Array, options?: AsyncOptions & { mode?: number }): Promise<void>;
