// SVG cutting diagram for one board or sheet.

import type { Board } from '../plan';

const SVG_NS = 'http://www.w3.org/2000/svg';
let uid = 0;

/** Pattern defs: hatched offcuts and a faint grain running along each piece. */
function defs(id: string) {
  const d = document.createElementNS(SVG_NS, 'defs');
  d.innerHTML = `
    <pattern id="waste-${id}" width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
      <line x1="0" y1="0" x2="0" y2="8" class="hatch" />
    </pattern>
    <pattern id="grain-${id}" width="160" height="24" patternUnits="userSpaceOnUse">
      <path class="grain" d="M0 5 C40 2 80 9 160 5 M0 13 C50 16 90 10 160 13 M0 20 C30 18 110 23 160 20" />
    </pattern>`;
  return d;
}

export function boardSvg(board: Board, scale: number): SVGSVGElement {
  const w = board.length * scale;
  const h = board.width * scale;
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
  svg.setAttribute('width', String(Math.round(w)));
  svg.setAttribute('height', String(Math.round(h)));
  svg.classList.add('board');
  const id = String(++uid);
  svg.append(defs(id));
  const rect = (x: number, y: number, rw: number, rh: number, cls: string, fill?: string) => {
    const r = document.createElementNS(SVG_NS, 'rect');
    if (fill) r.setAttribute('fill', fill);
    r.setAttribute('x', String(x));
    r.setAttribute('y', String(y));
    r.setAttribute('width', String(rw));
    r.setAttribute('height', String(rh));
    r.setAttribute('class', cls);
    svg.append(r);
  };
  rect(0, 0, w, h, 'stock');
  rect(0, 0, w, h, 'waste', `url(#waste-${id})`);
  for (const p of board.pieces) {
    rect(p.x * scale, p.y * scale, p.length * scale, p.width * scale, 'piece');
    rect(p.x * scale, p.y * scale, p.length * scale, p.width * scale, 'piece-grain', `url(#grain-${id})`);
    const pw = p.length * scale;
    const ph = p.width * scale;
    if (ph >= 10 && pw >= 30) {
      const t = document.createElementNS(SVG_NS, 'text');
      t.setAttribute('x', String(p.x * scale + pw / 2));
      t.setAttribute('y', String(p.y * scale + ph / 2));
      t.setAttribute('font-size', String(Math.min(12, ph * 0.6)));
      t.textContent = p.label;
      const title = document.createElementNS(SVG_NS, 'title');
      title.textContent = p.label;
      t.append(title);
      svg.append(t);
    }
  }
  return svg;
}
