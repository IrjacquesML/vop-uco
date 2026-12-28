// Mise en forme simple des pages. Tout le texte est échappé : aucun HTML écrit dans l'éditeur n'arrive dans la page.
const escape = (s) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/** Adresse interne, ancre, https, courriel ou téléphone ; refuse javascript:, data:, //site… */
export const safeUrl = (url) => (/^(\/(?![/\\])[^\s\\]*|#[\w-]*|https?:\/\/[^\s"'<>\\]+|mailto:[^\s"'<>]+|tel:[+\d .()-]+)$/i.test(url) ? url : null);

function inline(line) {
  const kept = []; // les liens et images sont mis de côté pour que leur adresse ne soit pas mise en forme
  const keep = (html) => `\u0000${kept.push(html) - 1}\u0000`;
  const styled = (s) => escape(s).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/\*(.+?)\*/g, '<em>$1</em>');
  const out = line.replace(/\u0000/g, '')
    .replace(/!\[([^\]]*)\]\((\/media\/images\/[\w.-]+)\)/g, (m, alt, src) => keep(`<img src="${escape(src)}" alt="${escape(alt)}" loading="lazy">`))
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (m, label, url) => (safeUrl(url) ? keep(`<a href="${escape(url)}"${/^https?:/i.test(url) ? ' rel="noopener"' : ''}>${styled(label)}</a>`) : m));
  return styled(out).replace(/\u0000(\d+)\u0000/g, (m, i) => kept[i]);
}

/** ## titre, ### sous-titre, - liste, 1. liste numérotée, > citation, **gras**, *italique*, [lien](adresse), ![texte](image) */
export function render(source) {
  return source.replace(/\r\n/g, '\n').split(/\n{2,}/).map((b) => b.trim()).filter(Boolean).map((block) => {
    const heading = /^(#{2,3}) +([^\n]+)(?:\n([^]*))?$/.exec(block);
    if (heading) return `<h${heading[1].length}>${inline(heading[2])}</h${heading[1].length}>${heading[3] ? render(heading[3]) : ''}`;
    const lines = block.split('\n');
    const list = (re, tag) => (lines.every((l) => re.test(l)) ? `<${tag}>${lines.map((l) => `<li>${inline(l.replace(re, ''))}</li>`).join('')}</${tag}>` : null);
    if (lines.every((l) => l.startsWith('>'))) return `<blockquote><p>${lines.map((l) => inline(l.replace(/^> ?/, ''))).join('<br>')}</p></blockquote>`;
    return list(/^- +/, 'ul') ?? list(/^\d+[.)] +/, 'ol') ?? `<p>${lines.map(inline).join('<br>')}</p>`;
  }).join('\n');
}

/** Page d'accueil : sections séparées par une ligne « --- » ; la première ligne « ## » d'une section est son titre. */
export function sections(source) {
  return source.replace(/\r\n/g, '\n').split(/\n-{3,}\n/).map((part) => {
    const m = /^\s*## +([^\n]+)\n?([^]*)$/.exec(part);
    return { heading: m?.[1] ?? '', html: render(m ? m[2] : part) };
  });
}
