// 扩大远程权限的动作要在电脑上用系统原生对话框确认（docs/planning/GATEWAY-SESSION-SECRET.md 选项 c）。
//
// 设置页经本机网关调用这些方法，而网关的 owner 身份可能被同一用户的进程冒充（例如智能体的命令）。所以只凭网关调用
// 不算数：经桌面服务的私有 bridge 请 Electron 主进程弹框，用户点了确认才执行。拿不到桌面服务（无界面的 dsh）时一律拒绝；
// 只有开发联调（development）在没有桌面外壳时放行，以便无界面的端到端测试。

const failure = (code, message) => Object.assign(new Error(message), { code })

/**
 * @param {object | undefined} services ctx.desktopServices
 * @param {object} request 确认框的种类和数据，见 dsh-desktop-pet lib/electron/native-confirm.mjs
 * @param {{ development?: boolean }} [options]
 * @returns {Promise<void>} 用户确认后返回；否则抛出带 code 的错误
 */
export async function confirmOnDesktop(services, request, { development = false } = {}) {
  const available = typeof services?.canConfirm === 'function' && typeof services.confirmAction === 'function' && services.canConfirm()
  if (!available) {
    if (development) return
    throw failure('confirm-unavailable', '需要在词元工坊桌面应用里确认，这个操作不能经网关直接执行 / This must be confirmed in the TokenWorks desktop app')
  }
  let confirmed
  try { confirmed = await services.confirmAction(request) } catch (error) {
    // 连接器在、但没有桌面在线（或这台桌面没被授权确认）：与「没有桌面外壳」同等处理，交给 owner 口令。
    if (error?.code === 'connector-unavailable' || error?.code === 'capability-not-granted') {
      throw failure('confirm-unavailable', '需要在词元工坊桌面应用里确认，这个操作不能经网关直接执行 / This must be confirmed in the TokenWorks desktop app')
    }
    throw failure('confirm-failed', '没能弹出确认框，请重试 / Could not show the confirmation, please retry')
  }
  if (confirmed !== true) throw failure('confirm-cancelled', '已在电脑上取消 / Cancelled on this computer')
}
