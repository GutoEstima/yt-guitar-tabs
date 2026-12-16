// Starts the local server and opens the browser. Used by dev.js (files on disk)
// and by the compiled Windows executable (files embedded in the .exe).
import {spawn} from 'node:child_process';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {createDesktopServer} from './server.js';

export function dataDirectory() {
  if (process.env.YTGT_DATA) return process.env.YTGT_DATA;
  if (process.platform === 'win32') return join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'YTGuitarTabs');
  return join(process.env.XDG_DATA_HOME || join(homedir(), '.local', 'share'), 'yt-guitar-tabs');
}

function openBrowser(url) {
  if (process.env.YTGT_NO_BROWSER) return;
  const [command, args] = process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]]
    : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  spawn(command, args, {stdio: 'ignore', detached: true, windowsHide: true}).on('error', () => {}).unref();
}

export async function start(readAsset) {
  const port = Number(process.env.PORT || 4188);
  const dataDir = dataDirectory();
  const app = createDesktopServer({dataDir, readAsset, port});
  try {
    const origin = await app.listen();
    console.log('YT Guitar Tabs rodando em ' + origin);
    console.log('Biblioteca: ' + dataDir);
    console.log('Feche esta janela para encerrar.');
    openBrowser(origin + '/');
  } catch (error) {
    if (error.code === 'EADDRINUSE') {
      // Already running: just open another browser tab.
      console.log('O app já está aberto. Abrindo o navegador...');
      openBrowser('http://localhost:' + port + '/');
      setTimeout(() => process.exit(0), 1500);
    } else {
      console.error(error);
      throw error;
    }
  }
}
