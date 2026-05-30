# Plan: Multi-panel para guppi

## Objetivo

Tener una página web que muestre **varias sesiones tmux de guppi simultáneamente** en paneles redimensionables, similar a los splits de tmux pero en el navegador.

## ⚙️ Arquitectura

```
Navegador ─── Multi-panel HTML/JS ──── WebSocket ──── guppi backend
                                                          │
                                                     ┌────┴────┐
                                                     │ tmux    │
                                                     │ sessions│
                                                     └─────────┘
```

- El multi-panel NO modifica el binario de guppi
- Reutiliza los WebSockets de sesión que ya expone guppi: `/ws/session?name=<session>`
- Se sirve como página HTML estática desde nginx o desde un nuevo puerto

## 🧱 Stack

| Componente | Opción | Por qué |
|-----------|--------|---------|
| **Terminal** | xterm.js | El estándar, ya lo usa guppi |
| **Layout** | [golden-layout](https://golden-layout.com/) | Paneles draggables, resize, persistencia. O [flexlayout-react](https://github.com/nicedoc/flexlayout-react) |
| **WebSocket** | Native JS WebSocket | Simple, directo |
| **Servicio** | Nginx, Caddy, o http-server | Servir estáticos |
| **Auth** | La propia de guppi (cookie de sesión) | Reutilizar |

## 📋 Fases

### Fase 1: Conectar un xterm.js externo a guppi ⏱ ~1h

- Página HTML simple con 1 xterm.js
- Se conecta vía WS a `ws://melmac-vps.tail9e61ba.ts.net/ws/session?name=0`
- Verificar que recibe output y puede enviar input
- Sirve desde el VPS con `npx http-server` o similar

**Criterio de éxito:** Poder ver y escribir en la sesión 0 desde el navegador

### Fase 2: Multi-panel con golden-layout ⏱ ~2-3h

- 2 paneles lado a lado
- Cada panel tiene su propio xterm.js conectado a una sesión distinta
- Los paneles se pueden redimensionar arrastrando el borde
- Selector de sesión para cada panel (dropdown con lista de sesiones)

**Criterio de éxito:** Tener sesión 0 a la izquierda y sesión 1 a la derecha, interactivas ambas

### Fase 3: Flexibilidad completa ⏱ ~3-4h

- Dividir paneles horizontal/vertical (botones + arrastrar)
- Reordenar paneles arrastrando
- Cerrar paneles (×)
- Teclas rápidas: Ctrl+K cambiar panel activo, Ctrl+W cerrar panel
- Estado del panel: nombre de sesión, indicador de actividad

### Fase 4: Acabado y producción ⏱ ~2-3h

- Layout persistente en localStorage
- Autenticación (heredar cookie de guppi redirect)
- PWA: manifest, service worker, instalable
- Responsive: layout se apila en móvil (1 panel a la vez)
- Tema oscuro/claro (heredar de guppi)

## 🧪 Prototipo rápido (Fase 1)

```html
<!DOCTYPE html>
<html>
<head>
  <link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/@xterm/xterm/css/xterm.css">
  <script src="https://cdn.jsdelivr.net/npm/@xterm/xterm"></script>
</head>
<body>
  <div id="terminal" style="height:100vh"></div>
  <script>
    const term = new Terminal();
    term.open(document.getElementById('terminal'));
    const ws = new WebSocket(
      `${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}/ws/session?name=0&cols=80&rows=24`
    );
    ws.onmessage = e => term.write(e.data);
    term.onData(d => ws.send(new TextEncoder().encode(d)));
  </script>
</body>
</html>
```

## 📌 Decisiones técnicas

| Decisión | Opción elegida | Alternativa |
|----------|---------------|-------------|
| Librería de layout | golden-layout | flexlayout-react, dockview |
| Formato de envío WS | TextEncoder (binary) | JSON (más overhead) |
| Resize | CSS resize + WS resize msg | Recrear terminal |
| Persistencia layout | localStorage | URL params |
| Servir página | Mismo puerto que guppi (ruta /multi/) | Puerto separado |

## ⚠️ Riesgos

- **Latencia**: Múltiples WS pueden saturar. Solución: un WS compartido con multiplexación
- **Resize**: Cada xterm.js necesita enviar resize al servidor. Solución: throttle (requestAnimationFrame)
- **Memoria**: Muchos xterm.js con scrollback grande. Solución: limitar scrollback por panel
- **Auth**: Las cookies de sesión de guppi se envían automáticamente con SameSite. Verificar que funciona con el WS
