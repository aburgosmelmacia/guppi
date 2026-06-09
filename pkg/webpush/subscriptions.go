package webpush

import (
	"encoding/json"
	"os"
	"path/filepath"
	"sync"

	wp "github.com/SherClockHolmes/webpush-go"
)

// Store manages push notification subscriptions persisted to disk
type Store struct {
	mu            sync.RWMutex
	subscriptions map[string]*wp.Subscription // keyed by endpoint URL
	filePath      string
}

// NewStore creates a new subscription store backed by file for persistence
func NewStore(filePath string) *Store {
	s := &Store{
		subscriptions: make(map[string]*wp.Subscription),
		filePath:      filePath,
	}
	s.load()
	return s
}

func (s *Store) load() {
	if s.filePath == "" {
		return
	}
	data, err := os.ReadFile(s.filePath)
	if err != nil {
		return
	}
	var subs []*wp.Subscription
	if err := json.Unmarshal(data, &subs); err != nil {
		return
	}
	for _, sub := range subs {
		if sub.Endpoint != "" {
			s.subscriptions[sub.Endpoint] = sub
		}
	}
}

func (s *Store) save() {
	if s.filePath == "" {
		return
	}
	subs := s.All()
	data, err := json.MarshalIndent(subs, "", "  ")
	if err != nil {
		return
	}
	if err := os.MkdirAll(filepath.Dir(s.filePath), 0700); err != nil {
		return
	}
	os.WriteFile(s.filePath, data, 0600)
}

// Add registers a push subscription
func (s *Store) Add(sub *wp.Subscription) {
	s.mu.Lock()
	s.subscriptions[sub.Endpoint] = sub
	s.mu.Unlock()
	s.save()
}

// Remove unregisters a push subscription by endpoint
func (s *Store) Remove(endpoint string) {
	s.mu.Lock()
	delete(s.subscriptions, endpoint)
	s.mu.Unlock()
	s.save()
}

// All returns a snapshot of all current subscriptions
func (s *Store) All() []*wp.Subscription {
	s.mu.RLock()
	defer s.mu.RUnlock()
	subs := make([]*wp.Subscription, 0, len(s.subscriptions))
	for _, sub := range s.subscriptions {
		subs = append(subs, sub)
	}
	return subs
}

// Count returns the number of active subscriptions
func (s *Store) Count() int {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return len(s.subscriptions)
}
