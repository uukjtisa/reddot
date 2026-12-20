// RedDot · Copyright (C) 2026 Niccc2007 · GPL-3.0-only with additional terms (ADDITIONAL-TERMS.md)
// The relay: a hidden frame of the extension's own, put in a page by a
// recorder (content/pipe.js), that carries the recording's pieces to the
// worker as binary. The extension's messaging (chrome.runtime) carries JSON
// only, so pieces went as base64 text through the browser's main thread: a
// third more data, and on a phone the browser's own thread choked on it
// ("isn't responding"). A page of the extension can post to the worker
// directly (postMessage, structured clone), so this one does.
//
// The recorder hands over a MessageChannel port first; pieces come in on it
// and go on to the worker as they are. The worker's answers (which batch it
// has taken) come back the same way. The page itself can post to this frame
// too, so the worker trusts a batch only with the token it gave the recorder.

let port = null;
const worker = navigator.serviceWorker;

addEventListener('message', (e) => {
  if (port || e.source !== parent || !e.ports?.[0] || e.data?.reddot !== 'pipe') return;
  port = e.ports[0];
  port.onmessage = ({ data }) => {
    worker.ready.then((reg) => reg.active?.postMessage(data)).catch(() => port.postMessage({ dead: true }));
  };
  worker.ready.then(
    () => port.postMessage({ ready: true }),
    () => port.postMessage({ dead: true }),
  );
});

// The worker's answers: setting onmessage starts their delivery.
worker.onmessage = ({ data }) => port?.postMessage(data);
