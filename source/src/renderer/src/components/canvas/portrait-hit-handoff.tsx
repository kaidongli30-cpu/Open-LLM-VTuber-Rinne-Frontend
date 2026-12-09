export interface PortraitHitTransition {
  handoff: PortraitHitHandoff;
  revision: number;
}

const HOLD_MS = 3000;

// MON-209: retain mask coordinates so the new SVG owns position and scale.
export class PortraitHitHandoff {
  private revision: number | undefined;
  private last: string | undefined;
  private expiresAt = 0;
  private waiting = false;

  begin(revision: number, now: number) {
    if (this.waiting && now >= this.expiresAt) this.expire();
    if (this.revision !== revision) {
      this.revision = revision;
      if (!this.waiting && this.last) this.expiresAt = now + HOLD_MS;
      this.waiting = !!this.last;
    }
    return this.waiting && this.last
      ? { d: this.last, expiresAt: this.expiresAt }
      : undefined;
  }

  sample(revision: number, d: string): boolean {
    if (revision !== this.revision || !d) return false;
    this.last = d;
    const replaced = this.waiting;
    this.waiting = false;
    return replaced;
  }

  expire() {
    if (!this.waiting) return;
    this.last = undefined;
    this.waiting = false;
  }

  reset() {
    this.last = undefined;
    this.revision = undefined;
    this.waiting = false;
  }
}

