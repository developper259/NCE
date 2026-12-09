export type ResolvedTheme = "dark" | "light";

export interface TitleBarOverlayTheme {
  readonly color: string;
  readonly symbolColor: string;
}

/**
 * The native Window Controls Overlay is painted by the OS on top of the web
 * contents, so a renderer-side modal scrim can never reach it. While a modal is
 * open the overlay therefore keeps its full-brightness color and reads as a
 * lighter block next to the scrimmed titlebar. The dimmed variant reproduces
 * what the scrim would have done to it: the theme's `--overlay-scrim` token
 * composited over the overlay colors, exactly like the browser composites it
 * over the titlebar.
 *
 * The scrim is not black in every theme, and its alpha differs per theme
 * (`--overlay-scrim` in src/css/var.css), so both values are kept per theme.
 * Using one shared black alpha made the light theme's block far darker than the
 * scrim around it, which is the mismatch this table exists to prevent.
 */
interface ModalScrim {
  readonly color: string;
  readonly alpha: number;
}

const MODAL_SCRIM: Readonly<Record<ResolvedTheme, ModalScrim>> = Object.freeze({
  dark: Object.freeze({ color: "#000000", alpha: 0.56 }),
  light: Object.freeze({ color: "#141e2c", alpha: 0.36 }),
});

function channels(hex: string): [number, number, number] {
  const value = Number.parseInt(hex.slice(1), 16);
  return [value >> 16, (value >> 8) & 0xff, value & 0xff];
}

function dimColor(hex: string, scrim: ModalScrim): string {
  const base = channels(hex);
  const over = channels(scrim.color);
  return `#${base
    .map((channel, index) =>
      Math.round(channel * (1 - scrim.alpha) + over[index] * scrim.alpha)
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;
}

function dimTheme(
  theme: TitleBarOverlayTheme,
  scrim: ModalScrim,
): TitleBarOverlayTheme {
  return Object.freeze({
    color: dimColor(theme.color, scrim),
    symbolColor: dimColor(theme.symbolColor, scrim),
  });
}

export const TITLEBAR_OVERLAY_THEME: Readonly<
  Record<ResolvedTheme, TitleBarOverlayTheme>
> = Object.freeze({
  dark: Object.freeze({ color: "#11151b", symbolColor: "#a6b1c0" }),
  light: Object.freeze({ color: "#edf0f4", symbolColor: "#586575" }),
});

export const TITLEBAR_OVERLAY_THEME_DIMMED: Readonly<
  Record<ResolvedTheme, TitleBarOverlayTheme>
> = Object.freeze({
  dark: dimTheme(TITLEBAR_OVERLAY_THEME.dark, MODAL_SCRIM.dark),
  light: dimTheme(TITLEBAR_OVERLAY_THEME.light, MODAL_SCRIM.light),
});

/** The scrim each dimmed overlay is derived from, exposed for tests. */
export const MODAL_SCRIM_TOKEN: Readonly<Record<ResolvedTheme, ModalScrim>> =
  MODAL_SCRIM;

export function titleBarOverlayFor(
  theme: ResolvedTheme,
  dimmed: boolean,
): TitleBarOverlayTheme {
  const palette = dimmed
    ? TITLEBAR_OVERLAY_THEME_DIMMED
    : TITLEBAR_OVERLAY_THEME;
  return palette[theme] ?? palette.dark;
}
