import type { DefaultTreeAdapterMap } from 'parse5'
type Node = DefaultTreeAdapterMap['node']
type Element = DefaultTreeAdapterMap['element']

export function* elements(node: Node, tags: string[]): Generator<Element> {
  if ('tagName' in node && tags.includes(node.tagName)) {
    yield node
  } else if ('childNodes' in node) {
    for (const child of node.childNodes) yield* elements(child, tags)
  }
}
export function content(node: Node): string {
  if ('value' in node) return node.value
  if ('tagName' in node) {
    if (node.tagName === 'sup') return ''
    if (node.tagName === 'br') return '\n'
  }
  return 'childNodes' in node ? node.childNodes.map(content).join('') : ''
}
