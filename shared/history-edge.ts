/** One request per visit to the top, never an automatic refill loop after a fetch. */
export class HistoryEdge {
  private armed = true

  reached(top: number, canLoad: boolean) {
    if (top > 64) this.armed = true
    if (top > 2 || !this.armed || !canLoad) return false
    this.requested()
    return true
  }

  requested() {
    this.armed = false
  }
}
