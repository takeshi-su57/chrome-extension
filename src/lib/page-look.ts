/**
 * How a page shows that LuckyPlans controls it (SECURITY.md, "Seen while it
 * acts"): a coloured frame around the page for as long as it may be
 * controlled, and while something is being done there a soft pulse and a Stop
 * button. Part of the page agent, so it must not need a stylesheet (a page's
 * content security policy would refuse one): styles are set one by one and
 * motion uses the Web Animations API, on opacity only (animating a shadow
 * across a whole window keeps the GPU busy).
 *
 * A page can remove the frame but not press the button: it is in a closed
 * shadow root and only a real click counts. The background puts the frame
 * back every few seconds; when the background is gone (the extension was
 * reloaded), the frame goes by itself, so it never claims what is not so.
 */
export const LOOK = 'data-luckyplans-frame';

export const LOOK_PACES = { calm: 1.5, normal: 1, quick: 0.6 } as const;
export type LookPace = keyof typeof LOOK_PACES;

/** What admins chose in the web app (Extension, Rules & skills). */
export interface LookSettings {
  /** #rrggbb. */
  color: string;
  pace: LookPace;
  /** Whether the cursor says what it is doing. */
  captions: boolean;
}

export const DEFAULT_LOOK: LookSettings = { color: '#d97757', pace: 'normal', captions: true };

/** The settings as the server gave them, or the defaults for what is not one. */
export function cleanLook(value: unknown): LookSettings {
  const { color, pace, captions } = (value ?? {}) as Record<string, unknown>;
  return {
    color: typeof color === 'string' && /^#[0-9a-f]{6}$/i.test(color) ? color : DEFAULT_LOOK.color,
    pace:
      typeof pace === 'string' && Object.hasOwn(LOOK_PACES, pace) ? (pace as LookPace) : 'normal',
    captions: typeof captions === 'boolean' ? captions : DEFAULT_LOOK.captions,
  };
}

export interface LookRequest {
  /** The page may be controlled now. */
  on: boolean;
  /** Something is being done on it: an action, a replay or an agent's run. */
  working: boolean;
  settings: LookSettings;
}

const LEASE_MS = 20_000;
const HOLD_MS = 1_500;

/** #rrggbb with an opacity, as rgba(). */
export function tint(color: string, alpha: number): string {
  const part = (at: number) => String(parseInt(color.slice(at, at + 2), 16));
  return `rgba(${part(1)}, ${part(3)}, ${part(5)}, ${String(alpha)})`;
}

/** Black or white, whichever reads better on a colour (WCAG contrast). */
export function inkOn(color: string): string {
  const [r = 0, g = 0, b = 0] = [1, 3, 5].map((at) => {
    const c = parseInt(color.slice(at, at + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.179 ? '#000000' : '#ffffff';
}

/**
 * Sets styles the page's own cannot override. `animated`: for an element an
 * animation moves. Chrome keeps `all: initial !important` as one declaration
 * that beats animations of every property, so there `all` is set plainly.
 */
export function setStyles(
  el: HTMLElement | SVGElement,
  styles: [string, string][],
  { animated = false } = {},
) {
  for (const [property, value] of styles)
    el.style.setProperty(property, value, animated && property === 'all' ? '' : 'important');
}

/** Absent where the page agent is tested without a real browser. */
export const canAnimate = (el: Element) =>
  typeof (el as { animate?: unknown }).animate === 'function';

/** Plays an animation that may be cancelled: that it was is no error. */
export function play(el: Element, frames: Keyframe[], options: KeyframeAnimationOptions) {
  const animation = el.animate(frames, options);
  animation.finished.catch(() => undefined);
  return animation;
}

export function createPageLook(onStop: () => void) {
  let frame: {
    host: HTMLElement;
    edge: HTMLElement;
    glow: HTMLElement;
    bar: HTMLElement;
    stop: HTMLElement;
    pulse: Animation | null;
  } | null = null;
  let lease: ReturnType<typeof setTimeout> | null = null;
  let held: ReturnType<typeof setTimeout> | null = null;
  let working = false;

  const clear = () => {
    if (lease) clearTimeout(lease);
    lease = null;
    frame?.pulse?.cancel();
    frame?.host.remove();
    frame = null;
    working = false;
  };

  const build = () => {
    // One left by an agent of an older version of the extension.
    document.querySelector(`[${LOOK}]`)?.remove();
    const host = document.createElement('div');
    host.setAttribute(LOOK, '');
    const cover: [string, string][] = [
      ['all', 'initial'],
      ['position', 'fixed'],
      ['inset', '0'],
      ['pointer-events', 'none'],
    ];
    setStyles(host, [...cover, ['z-index', '2147483646']]);
    const root = host.attachShadow({ mode: 'closed' });
    const edge = document.createElement('div');
    const glow = document.createElement('div');
    setStyles(edge, cover);
    setStyles(glow, [...cover, ['opacity', '0']], { animated: true });

    const bar = document.createElement('div');
    bar.setAttribute('role', 'status');
    setStyles(bar, [
      ['all', 'initial'],
      ['position', 'fixed'],
      ['left', '50%'],
      ['bottom', '16px'],
      ['transform', 'translateX(-50%)'],
      ['display', 'none'],
      ['align-items', 'center'],
      ['gap', '10px'],
      ['padding', '6px 6px 6px 14px'],
      ['border-radius', '999px'],
      ['background', '#111827'],
      ['color', '#f9fafb'],
      ['font', '13px/1.4 system-ui, sans-serif'],
      ['white-space', 'nowrap'],
      ['box-shadow', '0 4px 16px rgba(0, 0, 0, 0.35)'],
      ['pointer-events', 'none'],
    ]);
    bar.append('LuckyPlans is working on this page');
    const stop = document.createElement('button');
    stop.type = 'button';
    stop.textContent = 'Stop';
    setStyles(stop, [
      ['all', 'initial'],
      ['cursor', 'pointer'],
      ['padding', '5px 14px'],
      ['border-radius', '999px'],
      ['color', '#111827'],
      ['font', '600 13px/1.4 system-ui, sans-serif'],
      ['pointer-events', 'auto'],
    ]);
    stop.addEventListener('click', (event) => {
      if (!event.isTrusted) return;
      onStop();
    });
    bar.append(stop);
    root.append(edge, glow, bar);
    document.documentElement.append(host);
    return { host, edge, glow, bar, stop, pulse: null };
  };

  const render = () => {
    if (!frame) return;
    const busy = working && !held;
    setStyles(frame.edge, [['opacity', busy ? '1' : '0.6']]);
    setStyles(frame.bar, [['display', busy ? 'flex' : 'none']]);
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches || !canAnimate(frame.glow);
    if (busy && !still) {
      // An animation does not override an important style.
      frame.glow.style.setProperty('opacity', '0.25');
      frame.pulse ??= play(frame.glow, [{ opacity: 0.25 }, { opacity: 1 }], {
        duration: 1_000,
        direction: 'alternate',
        iterations: Infinity,
        easing: 'ease-in-out',
      });
    } else {
      frame.pulse?.cancel();
      frame.pulse = null;
      setStyles(frame.glow, [['opacity', busy ? '0.7' : '0']]);
    }
  };

  return {
    get working() {
      return working;
    },
    show(request: LookRequest) {
      if (!request.on) {
        clear();
        return;
      }
      if (!frame?.host.isConnected) {
        frame?.pulse?.cancel();
        frame = build();
      }
      working = request.working;
      const { color } = request.settings;
      setStyles(frame.edge, [
        ['box-shadow', `inset 0 0 0 3px ${color}, inset 0 0 18px ${tint(color, 0.55)}`],
      ]);
      setStyles(frame.glow, [['box-shadow', `inset 0 0 48px 10px ${tint(color, 0.6)}`]]);
      setStyles(frame.stop, [
        ['background', color],
        ['color', inkOn(color)],
      ]);
      render();
      if (lease) clearTimeout(lease);
      lease = setTimeout(clear, LEASE_MS);
    },
    /**
     * Holds still for a screenshot: no pulse and no bar over the page, so two
     * captures of an unchanged page are the same. Let go by itself if the
     * second call never comes.
     */
    async hold(on: boolean) {
      if (held) clearTimeout(held);
      held = on
        ? setTimeout(() => {
            held = null;
            render();
          }, HOLD_MS)
        : null;
      render();
      if (!on || !frame) return;
      // Two frames, so what is on screen is the still page; a hidden page draws none.
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 100);
        requestAnimationFrame(() =>
          requestAnimationFrame(() => {
            resolve();
          }),
        );
      });
    },
    /** Looks at the page as if the bar were not there. */
    without<T>(look: () => T): T {
      if (!frame || !working) return look();
      setStyles(frame.host, [['display', 'none']]);
      try {
        return look();
      } finally {
        setStyles(frame.host, [['display', 'block']]);
      }
    },
  };
}
