/** Recommendations for host-owned, explicit provisioning. No download side effects. */
export function getTranscriptionComponents() {
  return {engine:{id:'whisper-cpp',version:'1.9.5',license:'MIT',source:'https://github.com/ggml-org/whisper.cpp/tree/v1.9.5',
    linuxSource:{url:'https://codeload.github.com/ggml-org/whisper.cpp/tar.gz/refs/tags/v1.9.5',sha256:'ff1a9053feb509ff9d7729703355541ae9690073a6b1c40eb692c962e0dc1720'},
    binaries:[{platform:'win32',arch:'x64',filename:'whisper-bin-x64.zip',bytes:8928640,
      url:'https://github.com/ggml-org/whisper.cpp/releases/download/b5454/whisper-bin-x64.zip',
      sha256:'6ba69e3482d7826214f90a6a9c84ca07782aec1e1d0c6a7c30c994fd5d816ccb'}]},
    models:[{id:'whisper-tiny-q5_1',engine:'whisper-cpp',multilingual:true,filename:'ggml-tiny-q5_1.bin',bytes:32152673,license:'MIT',
      url:'https://huggingface.co/ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1/ggml-tiny-q5_1.bin',
      sha256:'818710568da3ca15689e31a743197b520007872ff9576237bda97bd1b469c3d7'}]}
}
