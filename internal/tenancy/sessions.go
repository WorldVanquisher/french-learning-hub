package tenancy

import (
	"crypto/sha256"
	"encoding/base64"
	"net/http"
	"sync"
	"time"

	"crypto/rand"
)

// SessionCookieName is the spike's session cookie.
const SessionCookieName = "flh_account_session"

// Sessions is the smallest Authenticator the spike needs: random ids kept in
// memory as digests, each bound to one account. It has no passwords, no
// sign-up and no persistence; those are the accounts store's job.
type Sessions struct {
	ttl time.Duration
	now func() time.Time

	mu sync.Mutex
	m  map[[32]byte]session
}

type session struct {
	account string
	expires time.Time
}

// NewSessions returns an empty store whose sessions live for ttl.
func NewSessions(ttl time.Duration, now func() time.Time) *Sessions {
	return &Sessions{ttl: ttl, now: now, m: map[[32]byte]session{}}
}

// Issue starts a session for an account and returns its secret id.
func (s *Sessions) Issue(accountID string) (string, error) {
	raw := make([]byte, 32)
	if _, err := rand.Read(raw); err != nil {
		return "", err
	}
	id := base64.RawURLEncoding.EncodeToString(raw)
	s.mu.Lock()
	defer s.mu.Unlock()
	s.m[sha256.Sum256([]byte(id))] = session{account: accountID, expires: s.now().Add(s.ttl)}
	return id, nil
}

// Revoke ends every session of an account (deletion, password change).
func (s *Sessions) Revoke(accountID string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for k, v := range s.m {
		if v.account == accountID {
			delete(s.m, k)
		}
	}
}

// Authenticate implements Authenticator from the session cookie only.
func (s *Sessions) Authenticate(r *http.Request) (string, bool) {
	c, err := r.Cookie(SessionCookieName)
	if err != nil || c.Value == "" {
		return "", false
	}
	key := sha256.Sum256([]byte(c.Value))
	s.mu.Lock()
	defer s.mu.Unlock()
	v, ok := s.m[key]
	if !ok {
		return "", false
	}
	if !s.now().Before(v.expires) {
		delete(s.m, key)
		return "", false
	}
	return v.account, true
}
