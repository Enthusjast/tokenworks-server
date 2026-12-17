// 打包时由 esbuild 的 dataurl 加载器把图片换成 data URL（tools/build/build-client-bundles.mjs）。
declare module '*.png' {
  const url: string
  export default url
}
