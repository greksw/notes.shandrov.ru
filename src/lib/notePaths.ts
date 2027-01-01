import { projectFor, rankRelated } from './related';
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
  const rank = rankRelated(notes);
  return notes.map(note => {
    const match = translations.get(key(note));
    const related = rank(note).map(n => ({ href: href(n), title: n.data.title }));
    const anchor = note.data.category.toLowerCase().replaceAll(' ', '-').replaceAll('&', 'and');
    const topicHref = (lang === 'ru' ? '/ru' : '') + '/topics/#' + encodeURIComponent(anchor);
    return {
      params: { id: slug(note) },
      props: { note, alternateHref: match ? href(match) : undefined, related, topicHref, project: projectFor(note) },
    };
  });
}
