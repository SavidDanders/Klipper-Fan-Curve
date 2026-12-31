// Use the colors picked in Mainsail or Fluidd, which both keep them in Moonraker.
//
// This file may be distributed under the terms of the GNU GPLv3 license.

const CARD = { dark: '#1e1e1e', light: '#ffffff' } // as in style.css
const DEFAULT_PRIMARY = '#2196f3'
const DEFAULT_LOGO = '#d41216'

const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16))

const hexColor = (text, fallback) => {
    const match = /^#?([\da-f]{6})/i.exec(text ?? '')
    return match ? `#${match[1].toLowerCase()}` : fallback
}

// WCAG contrast between two colors, from 1 to 21
export function contrast(a, b) {
    const [low, high] = [a, b].map((hex) => {
        const [r, g, b] = rgb(hex).map((v) => v / 255)
            .map((v) => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
        return 0.2126 * r + 0.7152 * g + 0.0722 * b
    }).sort((x, y) => x - y)
    return (high + 0.05) / (low + 0.05)
}

// Shift a color only as far as needed for a line to show up on a card
export function visible(color, mode) {
    const target = mode === 'light' ? 0 : 255
    let result = color
    for (let i = 1; i <= 10 && contrast(result, CARD[mode]) < 3; i++)
        result = '#' + rgb(color)
            .map((v) => Math.round(v + (target - v) * i / 10))
            .map((v) => v.toString(16).padStart(2, '0')).join('')
    return result
}

// "settings" is what the interface saved, "site" is its config.json
export function pickColors(isFluidd, settings, site) {
    if (isFluidd) {
        const theme = settings?.theme ?? {}
        const primary = hexColor(theme.color ?? theme.currentTheme?.primary,
            DEFAULT_PRIMARY)
        // Fluidd has only one color to pick
        return { primary, accent: primary,
            mode: theme.isDark === false ? 'light' : 'dark' }
    }
    const mode = settings?.mode ?? site?.defaultMode
    return {
        primary: hexColor(settings?.primary, DEFAULT_PRIMARY),
        accent: hexColor(settings?.logo, DEFAULT_LOGO),
        mode: mode === 'light' ? 'light' : 'dark',
    }
}

export async function useColors(api) {
    const site = await fetch('/config.json', { cache: 'no-store' })
        .then((r) => r.json()).catch(() => null)
    const saved = (name) =>
        api(`/server/database/item?namespace=${name}&key=uiSettings`)
            .then((item) => item.value).catch(() => null)
    const isFluidd = Boolean(site && 'themePresets' in site)
    const { primary, accent, mode } = pickColors(isFluidd,
        await saved(isFluidd ? 'fluidd' : 'mainsail'), site)
    const root = document.documentElement
    root.dataset.mode = mode
    const set = (name, value) => root.style.setProperty(name, value)
    set('--primary', primary)
    set('--on-primary',
        contrast(primary, '#ffffff') >= 3 ? '#ffffff' : '#000000')
    set('--primary-line', visible(primary, mode))
    set('--accent-line', visible(accent, mode))
    // index.html uses these next time, so the page has its colors right away
    try {
        localStorage.setItem('fan_curve_colors',
            JSON.stringify({ mode, style: root.style.cssText }))
    } catch { /* Not allowed, so the colors take a moment */ }
}
