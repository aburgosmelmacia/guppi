package summarize

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"strings"
	"time"
)

// Config holds the LLM API configuration
type Config struct {
	BaseURL string // e.g. "https://api.deepseek.com" or "https://api.openai.com/v1"
	APIKey  string
	Model   string // e.g. "deepseek-chat" or "deepseek-flash"
	Timeout time.Duration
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
	timeout := 30 * time.Second
	return &Config{
		BaseURL: base,
		APIKey:  os.Getenv("GUPPI_LLM_API_KEY"),
		Model:   model,
		Timeout: timeout,
	}
}

// SummarizeSession generates a summary of the session content
func (c *Config) SummarizeSession(ctx context.Context, taskName, content string) (string, error) {
	if c.APIKey == "" {
		return "", fmt.Errorf("GUPPI_LLM_API_KEY not set")
	}

	// Trim content to avoid huge prompts
	maxChars := 8000
	if len(content) > maxChars {
		content = content[len(content)-maxChars:]
	}

	prompt := fmt.Sprintf(`Eres un asistente que resume la actividad de una sesión de terminal de un agente de IA.

El agente está trabajando en: %s

Contenido reciente de la sesión (últimas líneas):
---
%s
---

Genera un resumen MUY conciso en español (máximo 4-5 líneas) que incluya:
1. 🎯 Objetivo: qué está haciendo el agente (1 línea)
2. ✅ Completado: pasos ya terminados
3. 🔄 En progreso: en qué está ahora
4. ⏳ Pendiente: qué queda por hacer

Responde SOLO con el resumen, sin introducciones ni despedidas. Usa los emojis exactamente como se indica.`, taskName, content)

	reqBody := map[string]interface{}{
		"model": c.Model,
		"messages": []map[string]string{
			{"role": "user", "content": prompt},
		},
		"temperature": 0.3,
		"max_tokens":   300,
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

	return strings.TrimSpace(result.Choices[0].Message.Content), nil
}
