/** One `IntersectionObserver` for every transcript row: each hears when it comes near the viewport. */
export class NearObserver {
  private readonly callbacks = new Map<Element, (near: boolean) => void>()
  private readonly observer: IntersectionObserver

  constructor(root: Element, margin: string) {
    this.observer = new IntersectionObserver((entries) => {
      for (const entry of entries) this.callbacks.get(entry.target)?.(entry.isIntersecting)
    }, { root, rootMargin: `${margin} 0px` })
  }

  observe(element: Element, callback: (near: boolean) => void) {
    this.callbacks.set(element, callback)
    this.observer.observe(element)
  }

  unobserve(element: Element) {
    this.callbacks.delete(element)
    this.observer.unobserve(element)
  }

  disconnect() {
    this.callbacks.clear()
    this.observer.disconnect()
  }
}
