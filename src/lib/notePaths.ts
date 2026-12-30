import { getCollection, type CollectionEntry } from 'astro:content';

type Note = CollectionEntry<'notes'>;
const slug = (note: Note) => note.id.replace(/^ru\//, '');
const key = (note: Note) => note.data.translationKey ?? slug(note);
const href = (note: Note) => (note.data.lang === 'ru' ? '/ru' : '') + '/notes/' + slug(note) + '/';

export async function notePaths(lang: 'en' | 'ru') {
  const all = await getCollection('notes');
  const notes = all.filter(n => n.data.lang === lang);
  const translations = new Map<string, Note>();
  for (const n of all.filter(n => n.data.lang !== lang)) {
    if (translations.has(key(n))) throw new Error('Duplicate translation: ' + key(n));
    translations.set(key(n), n);
  }
  return notes.map(note => {
    const match = translations.get(key(note));
    const tags = new Set(note.data.tags);
    const related = notes.filter(n => n.id !== note.id)
      .map(n => ({ n, score: n.data.tags.filter(t => tags.has(t)).length }))
      .filter(row => row.score > 0)
      .sort((a, b) => b.score - a.score || b.n.data.updated.valueOf() - a.n.data.updated.valueOf() || a.n.id.localeCompare(b.n.id))
      .slice(0, 3).map(({ n }) => ({ href: href(n), title: n.data.title }));
    return {
      params: { id: slug(note) },
      props: { note, alternateHref: match ? href(match) : undefined, related },
    };
  });
}
