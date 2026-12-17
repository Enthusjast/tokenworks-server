/**
 * `/skill` 的文案层：把宿主返回的技能目录变成微信能读的文字。
 *
 * 只做展示，**不产出任何给模型的东西**。执行技能走的是另一条本来就在的通道：
 * 用户直接发 `/技能名`，宿主 `dsh-tool-skill` 扫到手势后自己注入技能正文——
 * 与 GUI 里在输入框打 `/技能名` 完全同一条路。所以这里没有任何标签拼装、
 * 转义或正文处理，那些全是宿主的职责。
 *
 * 纯函数、无 I/O，文案可以直接断言，不必起一个假 agent。
 */
import type { SkillEntry } from "../dsh/ops.js";
/**
 * 列表一次最多显示多少个技能。
 *
 * 微信单条 4000 字符，而装满技能的 profile 可以有一百多个（`office` 系列本身
 * 就十几个）。截断而不是分页：技能列表是「找编号」用的，翻页会把编号和页面
 * 的对应关系搞乱，直接说「另有 N 个未显示」更诚实。
 */
export declare const SKILL_LIST_LIMIT = 25;
/** 折成一行：换行/连续空格压成单个空格，超长截断并加省略号。 */
export declare function oneLine(text: string, max: number): string;
/**
 * 解析 `/skill <目标>` 的结果：编号（1 起）或名称。
 *
 * 名称先精确匹配（忽略大小写），再唯一前缀匹配——`/skill office` 必须选中
 * `office` 而不是它的 `office-docx` 兄弟，所以精确匹配永远优先。前缀命中多个
 * 时**不猜**，把候选交回调用方列出：猜错技能就是让用户按另一套说明干活。
 */
export type SkillMatch = {
    kind: "one";
    entry: SkillEntry;
    index: number;
} | {
    kind: "ambiguous";
    candidates: SkillEntry[];
} | {
    kind: "none";
} | {
    kind: "out-of-range";
    total: number;
};
export declare function matchSkillTarget(entries: readonly SkillEntry[], target: string): SkillMatch;
/**
 * 列表回复。
 *
 * 末尾那段「怎么用」是这个命令存在的理由：`/skill` 本身不执行技能，执行是把
 * `/技能名` 直接发出去。不写清楚，用户会以为 `/skill 1` 会替他跑起来。
 */
export declare function formatSkillList(entries: readonly SkillEntry[]): string;
/**
 * 详情回复：完整描述 + 来源路径。
 *
 * 只展示 `description`，**不**展开技能正文——正文是给模型的操作说明（可能
 * 几千字），贴进聊天框既没人读，也会把用户真正要说的话淹没。
 *
 * 也不渲染 `whenToUse`：宿主的 `SkillSummary` 有这个字段，但真实技能（本机
 * 九个，含 `office` 全家）的 frontmatter 全都只写 `name` 和 `description`，
 * 所以那一行永远打不出来。留一个零命中的分支只会让人对着输出猜「这行哪来的」。
 *
 * 同样不附「执行：发 /xxx」那一行：一个技能名在别的技能里常是子技能名
 * （`office` 就带 `office-docx` 之类的兄弟），拼出来的命令未必是用户想执行
 * 的那条。
 */
export declare function formatSkillDetail(entry: SkillEntry, options?: {
    position?: number;
}): string;
/** 前缀命中多个时的候选提示（不猜，让用户自己挑）。 */
export declare function formatSkillAmbiguous(target: string, candidates: readonly SkillEntry[]): string;
