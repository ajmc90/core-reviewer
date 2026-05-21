export const CLIENT_SCRIPT = String.raw`
(function(){
  const vscode = acquireVsCodeApi();
  document.addEventListener('click', (ev)=>{
    // Per-row delete: must run BEFORE the data-recall handler so its
    // stopPropagation prevents the click from also re-opening the very
    // review the user just asked to forget. The history row is
    // <li data-recall=...><button data-delete=...>, so a naive top-down
    // dispatch would fire both.
    const del = ev.target.closest('[data-delete]');
    if (del) {
      ev.preventDefault();
      ev.stopPropagation();
      vscode.postMessage({ type: 'deleteHistory', id: del.dataset.delete });
      return;
    }
    const a = ev.target.closest('[data-act]');
    if (a) {
      ev.preventDefault();
      vscode.postMessage({ type: a.dataset.act });
      return;
    }
    const h = ev.target.closest('[data-recall]');
    if (h) {
      ev.preventDefault();
      vscode.postMessage({ type: 'recall', id: h.dataset.recall });
    }
  });
  document.addEventListener('keydown', (ev)=>{
    if (ev.key !== 'Enter' && ev.key !== ' ') return;
    // Enter/Space on the delete button — same skip-propagation rule.
    const del = ev.target.closest && ev.target.closest('[data-delete]');
    if (del) {
      ev.preventDefault();
      ev.stopPropagation();
      vscode.postMessage({ type: 'deleteHistory', id: del.dataset.delete });
      return;
    }
    const h = ev.target.closest && ev.target.closest('[data-recall]');
    if (h) {
      ev.preventDefault();
      vscode.postMessage({ type: 'recall', id: h.dataset.recall });
    }
  });
})();
`;
