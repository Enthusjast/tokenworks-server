// Static SVG frames isolate the page clock and facing behavior from character artwork.
export function pageSkin() {
  return {
    schemaVersion: 1, id: 'test-pet', name: 'Test pet', frame: { width: 192, height: 208 },
    animations: Object.fromEntries(['idle', 'think', 'attention', 'done', 'failed', 'sleep', 'drag', 'react', 'peek', 'greet']
      .map(name => [name, { image: `${name}.svg` }])),
  }
}
