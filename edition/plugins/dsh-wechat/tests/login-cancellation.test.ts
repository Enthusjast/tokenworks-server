import {afterEach,describe,expect,it,vi} from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const pending=vi.hoisted(()=>[] as Array<{resolve:(value:object)=>void}>);
vi.mock("../src/weixin/api.js",async importOriginal=>({
  ...await importOriginal<typeof import("../src/weixin/api.js")>(),
  getBotQrcode:vi.fn(async()=>({qrcode:"synthetic-qr",qrcode_img_content:"https://example.invalid/synthetic-qr"})),
  // An already-completing transport can resolve after cancellation. The token
  // commit must still reject this stale response, even if abort did not stop it.
  getQrcodeStatus:vi.fn(()=>new Promise(resolve=>pending.push({resolve}))),
}));
vi.mock("../src/weixin/monitor.js",async importOriginal=>({
  ...await importOriginal<typeof import("../src/weixin/monitor.js")>(),
  startMonitor:vi.fn(async()=>{}),
}));
import {WeChatDSHBridge} from "../src/bridge/bridge.js";
import {defaultConfig} from "../src/config.js";
import {loadToken} from "../src/weixin/auth.js";
import {startMonitor} from "../src/weixin/monitor.js";

const bridges:WeChatDSHBridge[]=[];
const dirs:string[]=[];
const tick=()=>new Promise<void>(resolve=>setImmediate(resolve));
const confirmed=(id:string)=>({status:"confirmed",bot_token:"synthetic-token-"+id,ilink_bot_id:id,ilink_user_id:"synthetic-user"});
function fixture(){
  const storageDir=fs.mkdtempSync(path.join(os.tmpdir(),"dsh-wx-cancel-"));dirs.push(storageDir);
  const bridge=new WeChatDSHBridge({get:()=>undefined,on:()=>()=>{}},{...defaultConfig(),storageDir});bridges.push(bridge);
  return {bridge,storageDir};
}
afterEach(async()=>{
  for(const item of pending)item.resolve(confirmed("cleanup"));
  await tick();
  for(const bridge of bridges)await bridge.stop();
  for(const dir of dirs)fs.rmSync(dir,{recursive:true,force:true});
  bridges.length=0;dirs.length=0;pending.length=0;vi.clearAllMocks();
});
describe("QR flow ownership",()=>{
  for(const action of ["logout","stop"] as const)it(`${action} prevents a late QR confirmation from restoring a token`,async()=>{
    const {bridge,storageDir}=fixture();
    await bridge.relogin();await vi.waitFor(()=>expect(pending).toHaveLength(1));
    const stopping=bridge[action]();pending[0]!.resolve(confirmed("old"));
    await stopping;await tick();
    expect(loadToken(storageDir)).toBeNull();
    expect(startMonitor).not.toHaveBeenCalled();
    expect(bridge.getStatus().phase).not.toBe("logged-in");
  });
  it("a replaced QR flow cannot overwrite the new account",async()=>{
    const {bridge,storageDir}=fixture();
    await bridge.relogin();await vi.waitFor(()=>expect(pending).toHaveLength(1));
    await bridge.relogin();await vi.waitFor(()=>expect(pending).toHaveLength(2));
    pending[1]!.resolve(confirmed("new"));await tick();
    expect(loadToken(storageDir)?.accountId).toBe("new");
    pending[0]!.resolve(confirmed("old"));await tick();
    expect(loadToken(storageDir)?.accountId).toBe("new");
    expect(bridge.getStatus().botId).toBe("new");
    expect(startMonitor).toHaveBeenCalledTimes(1);
  });
});
