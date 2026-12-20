// 桌面端插件用的协议转发：Electron 侧只从这里 import，线协议只有 shared 那一份实现。
// 相对路径从 lib/ 往上三层才是 edition/shared（与 Runtime 的同名转发文件同一种写法）。
export * from '../../../shared/connector-protocol.mjs'
