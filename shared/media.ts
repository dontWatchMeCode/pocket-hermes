/** Match the dashboard's image-only media surface, never an arbitrary file reader. */
export function isImageMediaPath(path: unknown): path is string {
  return typeof path === 'string' && path.length <= 4096
    && /^(?:\/(?!\/)|~\/)/.test(path)
    && ![...path].some(char => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)
    && /\.(?:png|jpe?g|gif|webp|bmp)$/i.test(path)
}

function previewLine(line: string): unknown {
  const match = /^ {0,3}MEDIA:[ \t]*(.+?)[ \t]*$/.exec(line.replace(/\r$/, ''))
  if (!match) return line
  let path = match[1]!
  if ((path.startsWith('"') && path.endsWith('"')) || (path.startsWith('\'') && path.endsWith('\''))) {
    path = path.slice(1, -1)
  }
  if (!isImageMediaPath(path)) return line
  // Build a node, not Markdown: filenames cannot alter link syntax or attributes.
  return ['img', { src: `/api/media?path=${encodeURIComponent(path)}`, alt: path.split('/').at(-1)!, loading: 'lazy' }]
}

function isLineBreak(node: unknown): boolean {
  return Array.isArray(node) && node[0] === 'br'
}

function previews(nodes: unknown[]) {
  for (const node of nodes) {
    if (!Array.isArray(node) || node[0] === 'pre' || node[0] === 'code') continue
    const children = node.slice(2)
    if (node[0] === 'p') {
      const result = children.flatMap((child, index) => {
        if (typeof child !== 'string') return [child]
        const lines = child.split('\n')
        return lines.flatMap((line, position) => {
          // A neighboring inline element is not a line boundary. Only interpret
          // whole lines, never text fragments inside or beside formatted code.
          const standalone = (position > 0 || index === 0 || isLineBreak(children[index - 1]))
            && (position < lines.length - 1 || index === children.length - 1 || isLineBreak(children[index + 1]))
          const content = standalone ? previewLine(line) : line
          return position === 0 ? [content] : ['\n', content]
        })
      })
      node.splice(2, children.length, ...result)
    } else previews(children)
  }
}

/** Convert standalone MEDIA lines after parsing; fenced and inline code stay literal. */
export const mediaImagePlugin = {
  name: 'media-images',
  post(state: { tree: { nodes: unknown[] } }) {
    previews(state.tree.nodes)
  }
}
