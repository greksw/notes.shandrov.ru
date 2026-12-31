import { defineConfig } from 'astro/config';
import sitemap from '@astrojs/sitemap';
import { satteri } from '@astrojs/markdown-satteri';

// Give wide Markdown tables their own keyboard-accessible scroll area.
const scrollableTables = {
  name: 'scrollable-tables',
  element: {
    filter: ['table'],
    visit(table) {
      return {
        type: 'element',
        tagName: 'div',
        properties: { className: ['table-scroll'], tabIndex: 0 },
        children: [table],
      };
    },
  },
};

export default defineConfig({
  site: 'https://notes.shandrov.ru',
  integrations: [sitemap()],
  markdown: {
    processor: satteri({ hastPlugins: [scrollableTables] }),
    shikiConfig: {
      theme: 'github-dark-default',
      wrap: true,
    },
  },
});
