/**
 * 시작 온보딩의 무대. 제독과 첫 사령관은 처음부터 끝까지 같은 요소이고, 장면이 바뀌면 자리만 옮긴다.
 *
 * 자리는 스프링으로 따라가므로 움직이는 도중에 다음 장면으로 넘어가도 지금 자리와 속도에서 그대로 이어진다.
 * React 없이 DOM에 직접 적는다. 매 프레임 화면을 다시 그리게 하지 않기 위해서다.
 */
export type StartScene = "greet" | "ai" | "crew" | "ask" | "leave";

export interface StartStageElements {
  readonly root: HTMLElement;
  readonly admiral: HTMLElement;
  readonly commodore: HTMLElement;
  readonly tag: HTMLElement;
  readonly speech: HTMLElement;
  readonly aura: HTMLElement;
  readonly ring: HTMLElement;
}

/** 콘솔에서 앉을 자리. 화면 좌표로 읽는다. */
export type SeatReader = () => DOMRect | null;

const STAGE_STIFFNESS = 92;
const SEAT_STIFFNESS = 60;
const HURRY_STIFFNESS = 900;
const HURRY_MS = 420;
const STEP_SEC = 1 / 240;
/** 캔버스 한 변에서 몸 아래끝까지의 비율. 제독과 몽글이가 같다. */
const FOOT = 0.325;
/** 위쪽 창 단추 줄, 두 줄짜리 말풍선과 꼬리가 차지하는 높이(px). */
const HEADROOM = 162;
/** 캐릭터를 그려 두는 크기(px). 화면에서는 배율로만 바꾼다. */
export const ACTOR_PX = 240;

class Actor {
  x = 0; y = 0; s = 0;
  vx = 0; vy = 0; vs = 0;
  tx = 0; ty = 0; ts = 0;
  lift = 0;
  rest = false;
  private float = 1;

  constructor(readonly element: HTMLElement, private readonly phase: number) {}

  to(x: number, y: number, s: number): void {
    this.tx = x; this.ty = y; this.ts = s;
    this.rest = false;
  }

  snap(): void {
    this.x = this.tx; this.y = this.ty; this.s = this.ts;
    this.vx = this.vy = this.vs = 0;
  }

  tick(dt: number, stiffness: number, damping: number, near: number, now: number, floating: boolean): void {
    if (!this.rest) {
      const c = 2 * Math.sqrt(stiffness) * damping;
      for (let left = dt; left > 0; left -= STEP_SEC) {
        const h = Math.min(left, STEP_SEC);
        this.vx += (stiffness * (this.tx - this.x) - c * this.vx) * h; this.x += this.vx * h;
        this.vy += (stiffness * (this.ty - this.y) - c * this.vy) * h; this.y += this.vy * h;
        this.vs += (stiffness * (this.ts - this.s) - c * this.vs) * h; this.s += this.vs * h;
      }
      const away = Math.abs(this.tx - this.x) + Math.abs(this.ty - this.y) + Math.abs(this.ts - this.s);
      if (away < near && Math.abs(this.vx) + Math.abs(this.vy) + Math.abs(this.vs) < near * 14) {
        this.snap();
        this.rest = true;
      }
    }
    this.float += ((floating ? 1 : 0) - this.float) * Math.min(1, dt * 3);
    this.lift = Math.sin(now * 1.5 + this.phase) * 3.5 * this.float;
    const tilt = clamp(this.vx * 0.012, -9, 9);
    const squash = clamp(this.vy * 0.00012, -0.07, 0.07);
    const scale = Math.max(0, this.s) / ACTOR_PX;
    this.element.style.transform = `translate(${this.x - ACTOR_PX / 2}px, ${this.y + this.lift - ACTOR_PX / 2}px) rotate(${tilt}deg) scale(${scale * (1 - squash)}, ${scale * (1 + squash)})`;
    this.element.style.visibility = this.s < 1 ? "hidden" : "";
  }

  /** 이름표가 발에서 떨어지는 만큼. 콘솔 자리에서는 이름표가 발에 붙는다. */
  get tagGap(): number { return 16 + 8 * this.float; }
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export class StartStage {
  private readonly admiral: Actor;
  private readonly commodore: Actor;
  private scene: StartScene | null = null;
  private crew = false;
  private speaker: Actor;
  private speechX = 0;
  private speechY = 0;
  private speechFresh = true;
  private silent = true;
  private hurryUntil = 0;
  private frame = 0;
  private last = 0;
  private seats: { readonly admiral: SeatReader; readonly commodore: SeatReader } | null = null;
  private onSeated: (() => void) | null = null;
  private calmTimer: ReturnType<typeof setTimeout> | null = null;
  private entered = false;

  constructor(private readonly elements: StartStageElements, private readonly calm: () => boolean) {
    this.admiral = new Actor(elements.admiral, 0);
    this.commodore = new Actor(elements.commodore, 2);
    this.speaker = this.admiral;
    this.last = performance.now();
    this.frame = requestAnimationFrame(this.tick);
  }

  dispose(): void {
    cancelAnimationFrame(this.frame);
    if (this.calmTimer !== null) clearTimeout(this.calmTimer);
    this.onSeated = null;
  }

  get moving(): boolean { return !this.admiral.rest || !this.commodore.rest; }

  /** 설치 화면이 걷힌 가운데에서 제독이 나온다. */
  enter(scene: StartScene, crew: boolean, panel: HTMLElement | null): void {
    const { width, height } = this.size();
    for (const actor of [this.admiral, this.commodore]) {
      actor.to(width / 2, height / 2 - 50, 0);
      actor.snap();
    }
    this.admiral.s = 20;
    this.admiral.vs = 300;
    this.admiral.vy = -160;
    this.entered = true;
    this.show(scene, crew, panel);
  }

  show(scene: StartScene, crew: boolean, panel: HTMLElement | null): void {
    const appears = crew && !this.crew && scene === "crew" && this.scene === "crew";
    this.scene = scene;
    this.crew = crew;
    if (!this.entered) return;
    if (appears && !this.calm()) {
      this.commodore.x = this.commodore.tx;
      this.commodore.y = this.commodore.ty;
      this.commodore.vy = -520;
      this.commodore.vs = 300;
    }
    this.move(() => this.place(panel));
  }

  /** 창 크기가 바뀌면 옮겨 가는 모습 없이 새 자리에 선다. */
  resize(panel: HTMLElement | null): void {
    if (!this.entered || this.scene === "leave") return;
    this.place(panel);
    this.settle();
  }

  /** 콘솔의 제자리로 간다. 둘 다 앉으면 `done`을 부른다. */
  leave(seats: { readonly admiral: SeatReader; readonly commodore: SeatReader }, crew: boolean, done: () => void): void {
    this.scene = "leave";
    this.crew = crew;
    this.seats = seats;
    this.onSeated = done;
    this.follow();
  }

  /** 말하는 쪽을 정한다. `null`이면 말을 마친 것이고, 말풍선은 하던 쪽에서 흐려진다. */
  speak(who: "admiral" | "commodore" | null): void {
    if (who === null) {
      this.silent = true;
      return;
    }
    this.speaker = who === "admiral" ? this.admiral : this.commodore;
    if (this.silent) this.speechFresh = true;
    this.silent = false;
  }

  /** 얼굴이 바뀔 때 한 번 폴짝 뛴다. */
  hop(): void {
    if (this.calm()) return;
    this.commodore.vy -= 260;
    this.commodore.vs -= 420;
    this.commodore.rest = false;
  }

  pulse(): void {
    if (this.calm()) return;
    this.admiral.vs += 260;
    this.admiral.rest = false;
  }

  /** 움직이는 중에 눌렀다. 남은 움직임을 바로 마친다. */
  hurry(): void {
    this.hurryUntil = performance.now() + HURRY_MS;
    for (const animation of this.elements.root.getAnimations({ subtree: true })) {
      if (animation.effect?.getTiming().iterations === Infinity) continue;
      try { animation.finish(); } catch { /* 끝이 없는 움직임은 둔다. */ }
    }
  }

  admiralCenter(): { readonly x: number; readonly y: number } {
    return { x: this.admiral.x, y: this.admiral.y };
  }

  private size(): { readonly width: number; readonly height: number } {
    return { width: this.elements.root.clientWidth, height: this.elements.root.clientHeight };
  }

  private settle(): void {
    this.admiral.snap();
    this.commodore.snap();
    this.speechFresh = true;
  }

  /** 움직임 줄이기에서는 잠깐 흐려졌다가 새 자리에서 나타난다. */
  private move(place: () => void): void {
    if (!this.calm()) { place(); return; }
    const { root } = this.elements;
    root.dataset.faded = "true";
    if (this.calmTimer !== null) clearTimeout(this.calmTimer);
    this.calmTimer = setTimeout(() => {
      this.calmTimer = null;
      place();
      this.settle();
      delete root.dataset.faded;
    }, 150);
  }

  private place(panel: HTMLElement | null): void {
    const { width: W, height: H } = this.size();
    const middle = W / 2;
    let k = clamp(Math.min(H / 800, W / 560), 0.6, 1.15);
    const gap = (this.scene === "crew" ? 48 : 60) * (0.4 + 0.6 * k);
    let ground = this.scene === "greet" ? H * 0.55 : Math.max(H * 0.42, 212 * k);
    // 낮은 창에서는 조작이 잘리지 않게 무대를 올리고 캐릭터를 줄인다.
    if (panel) {
      ground = Math.min(ground, Math.max(180, H - panel.offsetHeight - 20 - gap));
      // 위쪽 창 단추 줄과 두 줄짜리 말풍선이 설 자리를 뺀 나머지가 캐릭터의 몫이다.
      const tallest = this.scene === "greet" ? 250 : this.scene === "ai" ? 214 : 204;
      k = Math.min(k, Math.max(0.3, (ground - HEADROOM) / (tallest * (FOOT + 0.4))));
      panel.style.top = `${ground + gap}px`;
    }
    const stand = (actor: Actor, x: number, size: number, up = 0): void => actor.to(x, ground - size * FOOT - up, size);
    if (this.scene === "greet") stand(this.admiral, middle, 250 * k);
    if (this.scene === "ai") stand(this.admiral, middle, 214 * k);
    if (this.scene === "greet" || this.scene === "ai") this.commodore.to(middle + 120 * k, ground - 40, 0);
    if (this.scene === "crew") {
      if (this.crew) {
        stand(this.admiral, middle - 82 * k, 180 * k);
        stand(this.commodore, middle + 82 * k, 168 * k);
      } else {
        stand(this.admiral, middle, 200 * k);
        this.commodore.to(middle + 60 * k, ground - 30 * k, 0);
      }
    }
    if (this.scene === "ask") {
      stand(this.commodore, middle + 26 * k, 204 * k);
      stand(this.admiral, middle - 88 * k, 112 * k, 2);
    }
  }

  /** 앉을 자리는 콘솔이 자리를 잡는 동안 움직일 수 있어 매 프레임 다시 읽는다. */
  private follow(): void {
    if (!this.seats) return;
    const root = this.elements.root.getBoundingClientRect();
    const scale = this.elements.root.offsetWidth > 0 ? root.width / this.elements.root.offsetWidth : 1;
    const seat = (actor: Actor, rect: DOMRect | null): void => {
      if (!rect || rect.width <= 0) return;
      const x = (rect.x + rect.width / 2 - root.x) / scale;
      const y = (rect.y + rect.height / 2 - root.y) / scale;
      const size = rect.width / scale;
      if (Math.abs(actor.tx - x) + Math.abs(actor.ty - y) + Math.abs(actor.ts - size) > 0.5) actor.to(x, y, size);
    };
    seat(this.admiral, this.seats.admiral());
    if (this.crew) seat(this.commodore, this.seats.commodore());
  }

  private readonly tick = (now: number): void => {
    this.frame = requestAnimationFrame(this.tick);
    const dt = Math.min(0.05, (now - this.last) / 1000);
    this.last = now;
    if (!this.entered) return;
    const leaving = this.scene === "leave";
    if (leaving) this.follow();
    const hurried = now < this.hurryUntil;
    const stiffness = hurried ? HURRY_STIFFNESS : leaving ? SEAT_STIFFNESS : STAGE_STIFFNESS;
    // 제자리로 갈 때는 자리를 지나치지 않는다.
    const damping = leaving ? 1 : 0.8;
    const near = leaving ? 1.2 : 0.3;
    const floating = !leaving && !this.calm();
    this.admiral.tick(dt, stiffness, damping, near, now / 1000, floating);
    this.commodore.tick(dt, stiffness, damping, near, now / 1000, floating);

    const { admiral, commodore } = this;
    const { tag, aura, ring, speech } = this.elements;
    const half = (value: number): number => Math.round(value * 2) / 2;
    tag.style.transform = `translate(${half(commodore.x)}px, ${half(commodore.y + commodore.s * FOOT + commodore.tagGap)}px) translate(-50%, -50%) scale(${clamp(commodore.s / 60, 0, 1)})`;
    aura.style.transform = `translate(${admiral.x}px, ${admiral.y + admiral.lift}px) scale(${admiral.s / 200})`;
    ring.style.translate = `${admiral.x}px ${admiral.y}px`;

    // 말풍선은 말하는 쪽을 따라가되 창 밖으로 나가지 않는다.
    const { speaker } = this;
    const reach = Number(speech.dataset.width ?? 0) / 2;
    const width = this.size().width;
    const x = clamp(speaker.x, reach + 12, Math.max(reach + 12, width - reach - 12));
    const y = speaker.y - speaker.s * 0.4 - 34 * clamp(speaker.s / 150, 0.6, 1.1);
    const ease = this.speechFresh || this.calm() ? 1 : 1 - Math.exp(-dt * (hurried ? 40 : 11));
    this.speechX += (x - this.speechX) * ease;
    this.speechY += (y - this.speechY) * ease;
    this.speechFresh = false;
    speech.style.transform = `translate(${this.speechX}px, ${this.speechY}px)`;
    speech.style.setProperty("--start-speech-tail", `${clamp(speaker.x - this.speechX, 24 - reach, Math.max(24 - reach, reach - 24))}px`);

    if (leaving && admiral.rest && (!this.crew || commodore.rest)) {
      const done = this.onSeated;
      this.onSeated = null;
      done?.();
    }
  };
}
