let current = null;
const send = message => parent.postMessage({ mathNoteTikz: true, ...message }, '*');

document.addEventListener('tikzjax-load-finished', event => {
  if (current === null) return;
  const svg = event.target;
  if (!(svg instanceof SVGSVGElement)) return;
  send({ id: current, svg: svg.outerHTML });
  svg.remove();
  current = null;
});

new MutationObserver(records => {
  if (current === null) return;
  for (const record of records) {
    for (const node of record.addedNodes) {
      if (!(node instanceof HTMLImageElement) || !node.src.includes('invalid.site/img-not-found.png')) continue;
      node.remove();
      send({ id: current, error: 'Could not compile the TikZ diagram. Check its LaTeX source.' });
      current = null;
      return;
    }
  }
}).observe(document.body, { childList: true, subtree: true });

addEventListener('message', event => {
  if (event.source !== parent || current !== null || !event.data || event.data.mathNoteTikz !== true) return;
  const { id, source, macroDefinitions = '', libraries = [] } = event.data;
  if (typeof id !== 'number' || typeof source !== 'string' ||
      source.length > 50_000 || typeof macroDefinitions !== 'string' || macroDefinitions.length > 50_000 ||
      !Array.isArray(libraries) || libraries.length > 16 ||
      libraries.some(name => typeof name !== 'string' || !/^[a-z]+(?:\.[a-z]+)*$/.test(name))) return;
  current = id;
  const script = document.createElement('script');
  script.type = 'text/tikz';
  script.textContent = '\\usepackage{amsmath}\n\\usepackage{amssymb}\n\\usepackage{tikz-cd}\n' +
    (libraries.length ? `\\usetikzlibrary{${libraries.join(',')}}\n` : '') +
    macroDefinitions + '\n\\begin{document}\n' + source + '\n\\end{document}';
  document.body.appendChild(script);
});

send({ ready: true });
