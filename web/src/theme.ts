export const toolColors: Record<string, string> = {
    claude: '#c4a0ff',
    codex: '#66e088',
    copilot: '#66b3ff',
    opencode: '#bc8cff',
    pi: '#f59e0b',
}

export const statusConfig: Record<string, { color: string; label: string; icon?: string; bg?: string }> = {
    active: { color: 'var(--success)', label: 'Running', bg: 'color-mix(in oklch, var(--success) 8%, transparent)' },
    waiting: { color: 'var(--warning)', label: 'Waiting', icon: '●', bg: 'color-mix(in oklch, var(--warning) 8%, transparent)' },
    error: { color: 'var(--destructive)', label: 'Error', icon: '!', bg: 'color-mix(in oklch, var(--destructive) 8%, transparent)' },
    completed: { color: 'var(--success)', label: 'Completed', icon: '✓', bg: 'color-mix(in oklch, var(--success) 8%, transparent)' },
}

export interface ThemePreset {
    name: string
    label: string
    cssVars: Record<string, string>
    xterm: {
        background: string
        foreground: string
        cursor: string
        cursorAccent: string
        selectionBackground: string
        black: string
        red: string
        green: string
        yellow: string
        blue: string
        magenta: string
        cyan: string
        white: string
        brightBlack: string
        brightRed: string
        brightGreen: string
        brightYellow: string
        brightBlue: string
        brightMagenta: string
        brightCyan: string
        brightWhite: string
    }
}

export const themePresets: Record<string, ThemePreset> = {
    'dark': {
        name: 'dark',
        label: 'Dark',
        cssVars: {
            '--background': 'oklch(0.1 0 0)',
            '--foreground': 'oklch(0.85 0 0)',
            '--card': 'oklch(0.12 0 0)',
            '--card-foreground': 'oklch(0.85 0 0)',
            '--popover': 'oklch(0.12 0 0)',
            '--popover-foreground': 'oklch(0.85 0 0)',
            '--primary': 'oklch(0.7 0.1 210)',
            '--primary-foreground': 'oklch(0.1 0 0)',
            '--secondary': 'oklch(0.18 0 0)',
            '--secondary-foreground': 'oklch(0.68 0 0)',
            '--muted': 'oklch(0.15 0 0)',
            '--muted-foreground': 'oklch(0.55 0 0)',
            '--accent': 'oklch(0.5 0.1 210)',
            '--accent-foreground': 'oklch(0.1 0 0)',
            '--destructive': 'oklch(0.55 0.2 25)',
            '--destructive-foreground': 'oklch(0.95 0 0)',
            '--border': 'oklch(0.25 0 0)',
            '--input': 'oklch(0.15 0 0)',
            '--ring': 'oklch(0.7 0.1 210)',
            '--success': 'oklch(0.65 0.15 145)',
            '--warning': 'oklch(0.65 0.15 80)',
            '--sidebar': 'oklch(0.08 0 0)',
            '--sidebar-foreground': 'oklch(0.85 0 0)',
            '--sidebar-primary': 'oklch(0.7 0.1 210)',
            '--sidebar-primary-foreground': 'oklch(0.1 0 0)',
            '--sidebar-accent': 'oklch(0.18 0 0)',
            '--sidebar-accent-foreground': 'oklch(0.85 0 0)',
            '--sidebar-border': 'oklch(0.25 0 0)',
            '--sidebar-ring': 'oklch(0.7 0.1 210)',
            '--chart-primary': 'oklch(0.65 0.1 210)',
            '--chart-secondary': 'oklch(0.65 0.1 310)',
        },
        xterm: {
            background: '#1a1a1a',
            foreground: '#d4d4d4',
            cursor: '#d4d4d4',
            cursorAccent: '#1a1a1a',
            selectionBackground: 'rgba(212, 212, 212, 0.2)',
            black: '#1a1a1a',
            red: '#f44747',
            green: '#6a9955',
            yellow: '#d7ba7d',
            blue: '#569cd6',
            magenta: '#c586c0',
            cyan: '#4ec9b0',
            white: '#d4d4d4',
            brightBlack: '#808080',
            brightRed: '#f44747',
            brightGreen: '#6a9955',
            brightYellow: '#d7ba7d',
            brightBlue: '#569cd6',
            brightMagenta: '#c586c0',
            brightCyan: '#4ec9b0',
            brightWhite: '#e5e5e5',
        },
    },
    'light': {
        name: 'light',
        label: 'Light',
        cssVars: {
            '--background': 'oklch(0.97 0 0)',
            '--foreground': 'oklch(0.2 0 0)',
            '--card': 'oklch(1 0 0)',
            '--card-foreground': 'oklch(0.2 0 0)',
            '--popover': 'oklch(1 0 0)',
            '--popover-foreground': 'oklch(0.2 0 0)',
            '--primary': 'oklch(0.45 0.12 250)',
            '--primary-foreground': 'oklch(0.98 0 0)',
            '--secondary': 'oklch(0.92 0 0)',
            '--secondary-foreground': 'oklch(0.35 0 0)',
            '--muted': 'oklch(0.94 0 0)',
            '--muted-foreground': 'oklch(0.5 0 0)',
            '--accent': 'oklch(0.5 0.12 250)',
            '--accent-foreground': 'oklch(0.98 0 0)',
            '--destructive': 'oklch(0.5 0.2 25)',
            '--destructive-foreground': 'oklch(0.98 0 0)',
            '--border': 'oklch(0.85 0 0)',
            '--input': 'oklch(0.94 0 0)',
            '--ring': 'oklch(0.45 0.12 250)',
            '--success': 'oklch(0.5 0.15 145)',
            '--warning': 'oklch(0.55 0.15 80)',
            '--sidebar': 'oklch(0.95 0 0)',
            '--sidebar-foreground': 'oklch(0.2 0 0)',
            '--sidebar-primary': 'oklch(0.45 0.12 250)',
            '--sidebar-primary-foreground': 'oklch(0.98 0 0)',
            '--sidebar-accent': 'oklch(0.9 0 0)',
            '--sidebar-accent-foreground': 'oklch(0.2 0 0)',
            '--sidebar-border': 'oklch(0.85 0 0)',
            '--sidebar-ring': 'oklch(0.45 0.12 250)',
            '--chart-primary': 'oklch(0.5 0.12 250)',
            '--chart-secondary': 'oklch(0.5 0.12 310)',
        },
        xterm: {
            background: '#ffffff',
            foreground: '#383a42',
            cursor: '#383a42',
            cursorAccent: '#ffffff',
            selectionBackground: 'rgba(56, 58, 66, 0.15)',
            black: '#383a42',
            red: '#c94040',
            green: '#3d853b',
            yellow: '#8b6914',
            blue: '#2e5fd4',
            magenta: '#8e218e',
            cyan: '#016d96',
            white: '#d0d0d0',
            brightBlack: '#696c77',
            brightRed: '#d64a4a',
            brightGreen: '#4c9a47',
            brightYellow: '#9e7a1a',
            brightBlue: '#3a6ce8',
            brightMagenta: '#9e3a9e',
            brightCyan: '#0182b6',
            brightWhite: '#a0a1a7',
        },
    },
}

export function applyTheme(themeName: string, customTheme?: Record<string, string>) {
    const theme = themePresets[themeName] || themePresets['dark']
    for (const [key, value] of Object.entries(theme.cssVars)) {
        const override = customTheme?.[key]
        document.documentElement.style.setProperty(key, override || value)
    }
}

export function getXtermTheme(themeName: string) {
    const theme = themePresets[themeName] || themePresets['dark']
    return theme.xterm
}
