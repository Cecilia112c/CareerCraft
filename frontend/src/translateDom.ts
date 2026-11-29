import { watch } from 'vue'
import { language } from './i18n'
import translations from './i18n-map.json'

const dictionary = Object.fromEntries(Object.entries(translations as Record<string, string>)
  .filter(([source, target]) => !/[{}<>]|\$\{/.test(source) && !/[{}<>]|\$\{/.test(target))) as Record<string, string>
const originals = new WeakMap<Node, { original: string; translated: string }>()
const originalAttributes = new WeakMap<Element, Map<string, { original: string; translated: string }>>()
const attributes = ['placeholder', 'title', 'aria-label', 'alt']

function translate(value: string): string {
  const trimmed = value.trim()
  if (!trimmed) return value
  const exact = dictionary[trimmed]
  if (exact) return value.replace(trimmed, exact)
  return value
}

function updateText(node: Text) {
  const current = node.nodeValue || ''
  const previous = originals.get(node)
  const original = previous && current === previous.translated ? previous.original : current
  const next = language.value === 'en' ? translate(original) : original
  originals.set(node, { original, translated: next })
  if (current !== next) node.nodeValue = next
}

function updateElement(element: Element) {
  if (element.closest('script,style,textarea,[contenteditable="true"],[data-no-translate]')) return
  let saved = originalAttributes.get(element)
  if (!saved) { saved = new Map(); originalAttributes.set(element, saved) }
  for (const attribute of attributes) {
    const current = element.getAttribute(attribute)
    if (current == null) continue
    const previous = saved.get(attribute)
    const original = previous && current === previous.translated ? previous.original : current
    const next = language.value === 'en' ? translate(original) : original
    saved.set(attribute, { original, translated: next })
    if (current !== next) element.setAttribute(attribute, next)
  }
}

function scan(root: Node) {
  if (root instanceof Text) {
    if (!(root.parentElement?.closest('script,style,textarea,[contenteditable="true"],[data-no-translate]'))) updateText(root)
    return
  }
  if (!(root instanceof Element)) return
  updateElement(root)
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT)
  while (walker.nextNode()) {
    const node = walker.currentNode
    if (node instanceof Text) {
      if (!(node.parentElement?.closest('script,style,textarea,[contenteditable="true"],[data-no-translate]'))) updateText(node)
    } else if (node instanceof Element) updateElement(node)
  }
}

export function installPageTranslation() {
  const observer = new MutationObserver(records => {
    for (const record of records) {
      if (record.type === 'characterData') scan(record.target)
      else if (record.type === 'attributes') scan(record.target)
      else for (const node of record.addedNodes) scan(node)
    }
  })
  observer.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: attributes })
  watch(language, () => scan(document.body), { immediate: true, flush: 'post' })
}
