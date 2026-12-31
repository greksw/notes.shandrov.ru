// Rasterize localized cards at build time. No client JavaScript or remote assets.
import sharp from 'sharp';
import { mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';

let input = '';
for await (const chunk of process.stdin.setEncoding('utf8')) input += chunk;
const escape = text => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

function background(lang, article) {
  const accent = lang === 'ru' ? '#72e4ca' : '#94c5ff';
  const label = article ? (lang === 'ru' ? 'Техническая заметка' : 'Technical note')
                        : (lang === 'ru' ? 'База знаний' : 'Knowledge base');
  const lines = Array.from({length: 14}, (_, i) =>
    `<path d="M${860+i*24} 0 l225 225 -225 225" stroke="${accent}" opacity=".15" fill="none" stroke-width="2"/>`).join('');
  return Buffer.from(`<svg width="1200" height="630" xmlns="http://www.w3.org/2000/svg" font-family="DejaVu Sans">
    <rect width="1200" height="630" fill="#0d1927"/>${lines}
    <rect x="72" y="69" width="12" height="32" rx="3" fill="${accent}"/>
    <text x="104" y="96" fill="${accent}" font-size="29" font-weight="bold">${label}</text>
    <text x="1120" y="96" fill="#ffffff" text-anchor="end" font-size="26">${lang.toUpperCase()}</text>
    <path d="M72 501 H1128" stroke="#42556c" stroke-width="2"/>
    <text x="72" y="565" fill="#ffffff" font-size="29">Tudor Shandrov</text>
    <text x="1128" y="565" text-anchor="end" fill="${accent}" font-size="29">notes.shandrov.ru</text>
  </svg>`);
}

for (const {file, title, lang, article} of JSON.parse(input)) {
  const text = {text: '<span foreground="#f5f9ff">' + escape(title) + '</span>',
    font: 'DejaVu Sans Bold 66', rgba: true, width: 1040, wrap: 'word-char', spacing: 9};
  let heading;
  for (let size = 66; size >= 32; size -= 2) {
    text.font = 'DejaVu Sans Bold ' + size;
    heading = await sharp({text}).png().toBuffer({resolveWithObject: true});
    if (heading.info.height <= 312 && heading.info.width <= 1040) break;
    heading = null;
  }
  if (!heading) throw new Error('Review cover title for ' + file);
  await mkdir(dirname(file), {recursive: true});
  await sharp(background(lang, article)).composite([
    {input: heading.data, left: 72, top: Math.round(299 - heading.info.height / 2)}
  ]).png().toFile(file);
}
