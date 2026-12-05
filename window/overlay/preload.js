// The page gets two calls and nothing else: commands in, events out.
const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('overlay', {
  onCommand: (fn) => ipcRenderer.on('overlay:cmd', (_e, name, data) => fn(name, data)),
  send: (msg) => ipcRenderer.send('overlay:ev', msg),
})
