package http

import (
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
)

// A correct password clears the count at the moment it is judged: failures that
// arrive while its session is being created stay counted.
func TestThrottleSuccessClearsWhenItIsJudged(t *testing.T) {
	h := NewHandler(&fakeService{}, nil, nil, nil, nil, nil, nil, nil, nil, nil, WithAuth(sessionConfig(t)))
	routes := h.Routes()
	h.auth.rand = func(b []byte) (int, error) {
		lockOut := 0
		for i := 0; i < loginFailures; i++ {
			if signIn(routes, attacker, "nope nope nope", nil).Code == http.StatusUnauthorized {
				lockOut++
			}
		}
		if lockOut != loginFailures {
			t.Errorf("%d of %d failures answered 401", lockOut, loginFailures)
		}
		return len(b), nil
	}
	if rec := signIn(routes, attacker, testPassword, nil); rec.Code != http.StatusNoContent {
		t.Fatalf("sign-in: %d", rec.Code)
	}
	if rec := signIn(routes, attacker, "nope nope nope", nil); rec.Code != http.StatusTooManyRequests {
		t.Fatalf("failures recorded after the success were cleared: %d", rec.Code)
	}
}

type unreadBody struct{ t *testing.T }

func (b unreadBody) Read([]byte) (int, error) {
	b.t.Error("a waiting client's body was read")
	return 0, io.ErrUnexpectedEOF
}

// A client that already has to wait is answered without its body being read.
func TestThrottleAnswersAWaitingClientBeforeReading(t *testing.T) {
	h, _ := gated(t, sessionConfig(t))
	lockOut(t, h, attacker, nil)
	req := httptest.NewRequest(http.MethodPost, "/auth/login", unreadBody{t})
	req.ContentLength = 10
	req.RemoteAddr = attacker
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusTooManyRequests {
		t.Fatalf("waiting client: %d", rec.Code)
	}
}

// Many bursts, so that a check split from its record shows up reliably.
func TestThrottleHoldsOverManyBursts(t *testing.T) {
	cfg := sessionConfig(t)
	for round := 0; round < 500; round++ {
		h, _ := gated(t, cfg)
		if c := statusCounts(holdSignIns(t, h, 50, attacker, wrongBody)()); c[http.StatusUnauthorized] != loginFailures {
			t.Fatalf("round %d: %v", round, c)
		}
	}
}
