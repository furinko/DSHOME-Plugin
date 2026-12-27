// A legacy table-only board, deliberately without any execution templates.
export const publication = () => ({
  definition: {
    version: 3, name: '编辑部',
    tables: [
      { key: 'works', label: '作品', primary: 'title', fields: [
        { key: 'title', label: '书名', type: 'text' },
        { key: 'count', label: '交付数', type: 'number', formula: 'count(steps.result,steps.ref,title)' },
      ] },
      { key: 'steps', label: '进展', fields: [
        { key: 'ref', label: '作品', type: 'text', required: true },
        { key: 'result', label: '成果', type: 'text', required: true },
      ] },
    ],
    views: [
      { key: 'list', kind: 'table', title: '作品', table: 'works' },
      { key: 'deliveries', kind: 'table', title: '进展', table: 'steps', link: { table: 'works', field: 'ref', target: 'title' } },
    ],
  },
  data: { works: [{ _id: 'a', title: 'One' }, { _id: 'b', title: 'Two' }], steps: [] },
});
