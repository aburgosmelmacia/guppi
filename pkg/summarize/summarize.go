package summarize

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"strconv"
	"strings"
	"time"
)

// Config holds the LLM API configuration
type Config struct {
	BaseURL   string // e.g. "https://api.deepseek.com" or "https://api.openai.com/v1"
	APIKey    string
	Model     string // e.g. "deepseek-chat" or "deepseek-flash"
	Timeout   time.Duration
	MaxTokens int
}

// DefaultConfig returns a config from environment variables
func DefaultConfig() *Config {
	base := os.Getenv("GUPPI_LLM_BASE_URL")
	if base == "" {
		base = "https://api.deepseek.com"
	}
	model := os.Getenv("GUPPI_LLM_MODEL")
	if model == "" {
		model = "deepseek-chat"
	}
	timeout := 45 * time.Second
	if raw := os.Getenv("GUPPI_LLM_TIMEOUT_SECONDS"); raw != "" {
		if seconds, err := strconv.Atoi(raw); err == nil && seconds > 0 {
			timeout = time.Duration(seconds) * time.Second
		}
	}
	maxTokens := 1600
	if raw := os.Getenv("GUPPI_LLM_MAX_TOKENS"); raw != "" {
		if tokens, err := strconv.Atoi(raw); err == nil && tokens > 0 {
			maxTokens = tokens
		}
	}
	return &Config{
		BaseURL:   base,
		APIKey:    os.Getenv("GUPPI_LLM_API_KEY"),
		Model:     model,
		Timeout:   timeout,
		MaxTokens: maxTokens,
	}
}

// SummarizeSession generates a summary of the session content
func (c *Config) SummarizeSession(ctx context.Context, taskName, content string) (string, error) {
	if c.APIKey == "" {
		return "", fmt.Errorf("GUPPI_LLM_API_KEY not set")
	}

	// Trim content to avoid huge prompts
	maxChars := 16000
	if len(content) > maxChars {
		content = content[len(content)-maxChars:]
	}

	prompt := fmt.Sprintf(`Eres un asistente que resume la actividad de una sesión de terminal de un agente de IA para que una persona pueda cambiar rápido de contexto y tomar la siguiente decisión sin releer la terminal.

Sesión/tarea: %s

Contenido reciente de la sesión:
---
%s
---

Genera un resumen en español, útil y bastante exhaustivo, aprovechando el espacio disponible.

Formato obligatorio:
- TEXTO PLANO solamente. No uses Markdown: nada de asteriscos, negritas, backticks, almohadillas, tablas ni bloques de código.
- Usa estos apartados exactamente, con emoji y título normal:
🎯 Objetivo actual
📌 Contexto clave
✅ Hecho
🔄 Estado actual
⚠️ Riesgos o bloqueos
⏭️ Próximas acciones/decisiones

Contenido esperado:
- 10 a 18 líneas en total.
- Sé concreto: conserva nombres de tareas, IDs, rutas, comandos relevantes, cifras, errores, URLs, ramas, commits, servicios, horarios y decisiones tomadas.
- Distingue hechos confirmados de inferencias.
- Si falta información en la terminal, dilo explícitamente.
- No inventes datos.
- No empieces con frases tipo "Aquí tienes" ni termines con despedidas.

Responde SOLO con el resumen.`, taskName, content)

	reqBody := map[string]interface{}{
		"model": c.Model,
		"messages": []map[string]string{
			{"role": "user", "content": prompt},
		},
		"temperature": 0,
		"max_tokens":  c.MaxTokens,
	}

	jsonBody, _ := json.Marshal(reqBody)
	url := strings.TrimRight(c.BaseURL, "/") + "/v1/chat/completions"

	httpReq, err := http.NewRequestWithContext(ctx, "POST", url, bytes.NewReader(jsonBody))
	if err != nil {
		return "", err
	}
	httpReq.Header.Set("Content-Type", "application/json")
	httpReq.Header.Set("Authorization", "Bearer "+c.APIKey)

	client := &http.Client{Timeout: c.Timeout}
	resp, err := client.Do(httpReq)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()

	body, _ := io.ReadAll(resp.Body)
	if resp.StatusCode != 200 {
		return "", fmt.Errorf("LLM API error %d: %s", resp.StatusCode, string(body))
	}

	var result struct {
		Choices []struct {
			Message struct {
				Content string `json:"content"`
			} `json:"message"`
		} `json:"choices"`
	}
	if err := json.Unmarshal(body, &result); err != nil {
		return "", err
	}
	if len(result.Choices) == 0 {
		return "", fmt.Errorf("empty response from LLM")
	}

	return cleanPlainTextSummary(result.Choices[0].Message.Content), nil
}

func cleanPlainTextSummary(summary string) string {
	out := strings.TrimSpace(summary)
	// Defensive cleanup: the prompt forbids Markdown, but strip common raw markers if the model ignores it.
	out = strings.ReplaceAll(out, "**", "")
	out = strings.ReplaceAll(out, "__", "")
	out = strings.ReplaceAll(out, "`", "")
	out = strings.ReplaceAll(out, "```", "")
	lines := strings.Split(out, "\n")
	for i, line := range lines {
		trimmed := strings.TrimSpace(line)
		trimmed = strings.TrimLeft(trimmed, "#")
		trimmed = strings.TrimSpace(trimmed)
		lines[i] = trimmed
	}
	return strings.TrimSpace(strings.Join(lines, "\n"))
}
