package listening_test

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"french-learning-app/internal/config"
	"french-learning-app/internal/domain"
	"french-learning-app/internal/listening"
	"french-learning-app/internal/listening/listeningfake"
)

// serveBody answers every request with one fixed status and body.
func serveBody(t *testing.T, status int, body string) *httptest.Server {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(status)
		_, _ = w.Write([]byte(body))
	}))
	t.Cleanup(srv.Close)
	return srv
}

// ---- factories ----

func TestFactories_DisabledIsNilAndUnknownKindsAreRefused(t *testing.T) {
	if g, err := listening.New(config.ListeningConfig{Provider: config.ListeningDisabled}); g != nil || err != nil {
		t.Fatalf("disabled generator = %v, %v; want nil, nil", g, err)
	}
	if s, err := listening.NewPlaylistSource(config.ListeningDailyConfig{Source: config.ListeningSourceDisabled}); s != nil || err != nil {
		t.Fatalf("disabled source = %v, %v; want nil, nil", s, err)
	}
	if n, err := listening.NewNotifier(config.ListeningDailyConfig{Notify: config.ListeningNotifyDisabled}); n != nil || err != nil {
		t.Fatalf("disabled notifier = %v, %v; want nil, nil", n, err)
	}

	// There is no fallback: an unknown value (including the empty one) is an error
	// that names it, and returns no provider.
	if g, err := listening.New(config.ListeningConfig{Provider: "anthropic", OpenAIAPIKey: "sk-never-printed"}); g != nil || err == nil ||
		!strings.Contains(err.Error(), `"anthropic"`) || strings.Contains(err.Error(), "sk-never-printed") {
		t.Fatalf("unknown provider = %v, %v", g, err)
	}
	if g, err := listening.New(config.ListeningConfig{}); g != nil || err == nil {
		t.Fatalf("zero provider = %v, %v; want an error", g, err)
	}
	if s, err := listening.NewPlaylistSource(config.ListeningDailyConfig{Source: "rss"}); s != nil || err == nil || !strings.Contains(err.Error(), `"rss"`) {
		t.Fatalf("unknown source = %v, %v", s, err)
	}
	if n, err := listening.NewNotifier(config.ListeningDailyConfig{Notify: "email", TelegramBotToken: "123:never-printed"}); n != nil || err == nil ||
		!strings.Contains(err.Error(), `"email"`) || strings.Contains(err.Error(), "never-printed") {
		t.Fatalf("unknown notifier = %v, %v", n, err)
	}
}

func TestFactories_EnabledBuildTheNamedAdapters(t *testing.T) {
	g, err := listening.New(config.ListeningConfig{Provider: config.ListeningOpenAI, OpenAIAPIKey: "k", OpenAIModel: "m", OpenAIBaseURL: "http://x", OpenAITimeout: time.Second})
	if err != nil || g == nil {
		t.Fatalf("openai generator = %v, %v", g, err)
	}
	if _, ok := g.(*listening.OpenAI); !ok {
		t.Fatalf("generator is %T, want *listening.OpenAI", g)
	}
	s, err := listening.NewPlaylistSource(config.ListeningDailyConfig{Source: config.ListeningSourceYouTube, PlaylistID: "PLx", YouTubeBaseURL: "http://x", PlaylistMaxItems: 10, YouTubeTimeout: time.Second})
	if err != nil || s == nil || s.Name() != "youtube-data-api-v3:playlistItems" {
		t.Fatalf("youtube source = %v, %v", s, err)
	}
	n, err := listening.NewNotifier(config.ListeningDailyConfig{Notify: config.ListeningNotifyTelegram, TelegramBotToken: "1:t", TelegramChatID: "1", TelegramBaseURL: "http://x", TelegramTimeout: time.Second})
	if err != nil || n == nil || n.Channel() != "telegram" {
		t.Fatalf("telegram notifier = %v, %v", n, err)
	}
}

// NewServices is what the server and the operator command both call: an
// unsupported part stops startup instead of building a half-configured service.
func TestNewServices_PropagatesEachFactoryErrorAndBuildsWhenDisabledOrEnabled(t *testing.T) {
	disabled := config.Config{
		Listening:      config.ListeningConfig{Provider: config.ListeningDisabled},
		ListeningDaily: config.ListeningDailyConfig{Source: config.ListeningSourceDisabled, Notify: config.ListeningNotifyDisabled},
	}
	lessons, daily, err := listening.NewServices(disabled, nil)
	if err != nil || lessons == nil || daily == nil {
		t.Fatalf("disabled config: %v %v %v", lessons, daily, err)
	}

	enabled := disabled
	enabled.Listening = config.ListeningConfig{Provider: config.ListeningOpenAI, OpenAIAPIKey: "k", OpenAIModel: "m", OpenAIBaseURL: "http://x", OpenAITimeout: time.Second}
	enabled.ListeningDaily = config.ListeningDailyConfig{
		Source: config.ListeningSourceYouTube, PlaylistID: "PLx", YouTubeBaseURL: "http://x", PlaylistMaxItems: 120, YouTubeTimeout: time.Second,
		Notify: config.ListeningNotifyTelegram, TelegramBotToken: "1:t", TelegramChatID: "1", TelegramBaseURL: "http://x", TelegramTimeout: time.Second,
		Location: time.UTC,
	}
	if lessons, daily, err := listening.NewServices(enabled, nil); err != nil || lessons == nil || daily == nil {
		t.Fatalf("enabled config: %v %v %v", lessons, daily, err)
	}

	for name, mutate := range map[string]func(*config.Config){
		"generator": func(c *config.Config) { c.Listening.Provider = "bogus" },
		"source":    func(c *config.Config) { c.ListeningDaily.Source = "bogus" },
		"notifier":  func(c *config.Config) { c.ListeningDaily.Notify = "bogus" },
	} {
		cfg := disabled
		mutate(&cfg)
		l, d, err := listening.NewServices(cfg, nil)
		if err == nil || !strings.Contains(err.Error(), `"bogus"`) || l != nil || d != nil {
			t.Errorf("%s: NewServices = %v %v %v; want nil services and an error naming the value", name, l, d, err)
		}
	}
}

// ---- YouTube playlist ----

func TestYouTubePlaylist_ClampsTheItemLimit(t *testing.T) {
	cases := []struct {
		name     string
		max      int
		wantN    int
		wantCall int
	}{
		{"zero uses the default", 0, domain.DefaultPlaylistItems, 1},
		{"negative uses the default", -5, domain.DefaultPlaylistItems, 1},
		{"above the cap is cut to it", 5000, domain.MaxPlaylistItems, 4},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			fake := listeningfake.NewYouTube(t, ytKey, videos(300)...)
			got, err := listening.NewYouTubePlaylist(ytKey, playlist, fake.URL(), c.max, time.Second).List(context.Background())
			if err != nil {
				t.Fatal(err)
			}
			if len(got.Items) != c.wantN || fake.Calls() != c.wantCall {
				t.Fatalf("items %d calls %d; want %d and %d", len(got.Items), fake.Calls(), c.wantN, c.wantCall)
			}
		})
	}
}

func TestYouTubePlaylist_Name(t *testing.T) {
	if got := listening.NewYouTubePlaylist("k", "PLx", "http://x", 1, time.Second).Name(); got != "youtube-data-api-v3:playlistItems" {
		t.Fatalf("Name = %q", got)
	}
}

func TestYouTubePlaylist_AcceptsATrailingSlashInTheBaseURL(t *testing.T) {
	fake := listeningfake.NewYouTube(t, ytKey, videos(2)...)
	got, err := listening.NewYouTubePlaylist(ytKey, playlist, fake.URL()+"/", 50, time.Second).List(context.Background())
	if err != nil || len(got.Items) != 2 {
		t.Fatalf("listing = %+v, %v", got, err)
	}
}

func entry(id, title, extra string) string {
	return fmt.Sprintf(`{"snippet":{"title":%q%s},"contentDetails":{"videoId":%q,"videoPublishedAt":"2026-11-01T08:00:00-05:00"},"status":{"privacyStatus":"public"}}`, title, extra, id)
}

func TestYouTubePlaylist_UsesTheReportedPositionAndNormalizesPublishTimeToUTC(t *testing.T) {
	srv := serveBody(t, http.StatusOK, `{"items":[`+entry("FLHvideo001", "Un", `,"position":7`)+`,`+entry("FLHvideo002", "Deux", "")+`]}`)
	got, err := listening.NewYouTubePlaylist(ytKey, playlist, srv.URL, 50, time.Second).List(context.Background())
	if err != nil || len(got.Items) != 2 {
		t.Fatalf("listing = %+v, %v", got, err)
	}
	if got.Items[0].Position != 7 {
		t.Fatalf("reported position = %d, want 7", got.Items[0].Position)
	}
	if got.Items[1].Position != 1 {
		t.Fatalf("missing position falls back to the list index: %d, want 1", got.Items[1].Position)
	}
	at := got.Items[0].PublishedAt
	if at == nil || at.Location() != time.UTC || at.Format(time.RFC3339) != "2026-11-01T13:00:00Z" {
		t.Fatalf("PublishedAt = %v, want 2026-11-01T13:00:00Z", at)
	}
}

func TestYouTubePlaylist_AnUnparsablePublishTimeKeepsTheItemWithoutIt(t *testing.T) {
	body := `{"items":[{"snippet":{"title":"Un"},"contentDetails":{"videoId":"FLHvideo001","videoPublishedAt":"yesterday"},"status":{"privacyStatus":"public"}}]}`
	got, err := listening.NewYouTubePlaylist(ytKey, playlist, serveBody(t, 200, body).URL, 50, time.Second).List(context.Background())
	if err != nil || len(got.Items) != 1 || got.Items[0].PublishedAt != nil || got.Skipped != 0 {
		t.Fatalf("listing = %+v, %v", got, err)
	}
}

func TestYouTubePlaylist_RefusesInvalidResponsesWithoutStoringAnything(t *testing.T) {
	cases := []struct {
		name string
		body string
		max  int
	}{
		{"more items than requested", `{"items":[` + entry("FLHvideo001", "A", "") + `,` + entry("FLHvideo002", "B", "") + `]}`, 1},
		{"malformed page token", `{"nextPageToken":"bad token!","items":[` + entry("FLHvideo001", "A", "") + `]}`, 120},
		{"oversized response", `{"items":[],"pad":"` + strings.Repeat("x", 1<<20) + `"}`, 50},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			got, err := listening.NewYouTubePlaylist(ytKey, playlist, serveBody(t, 200, c.body).URL, c.max, time.Second).List(context.Background())
			if !errors.Is(err, domain.ErrPlaylistInvalid) {
				t.Fatalf("err = %v, want ErrPlaylistInvalid", err)
			}
			if len(got.Items) != 0 || got.Skipped != 0 || got.PlaylistID != "" {
				t.Fatalf("a failed read returned a partial listing: %+v", got)
			}
		})
	}
}

func TestYouTubePlaylist_CallerCancellationIsATimeoutNotAnOutage(t *testing.T) {
	fake := listeningfake.NewYouTube(t, ytKey, videos(3)...)
	fake.Set(listeningfake.ModeHang, 0, 2*time.Second)
	ctx, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
	defer cancel()
	_, err := listening.NewYouTubePlaylist(ytKey, playlist, fake.URL(), 50, 5*time.Second).List(ctx)
	if !errors.Is(err, domain.ErrPlaylistTimeout) {
		t.Fatalf("err = %v, want ErrPlaylistTimeout", err)
	}
}

func TestYouTubePlaylist_RedirectsAreNotFollowed(t *testing.T) {
	target := listeningfake.NewYouTube(t, ytKey, videos(1)...)
	redirect := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, target.URL()+r.URL.Path+"?"+r.URL.RawQuery, http.StatusFound)
	}))
	defer redirect.Close()
	_, err := listening.NewYouTubePlaylist(ytKey, playlist, redirect.URL, 50, time.Second).List(context.Background())
	if !errors.Is(err, domain.ErrPlaylistUnavailable) {
		t.Fatalf("err = %v, want ErrPlaylistUnavailable", err)
	}
	if target.Calls() != 0 {
		t.Fatal("the API key header was sent to the redirect target")
	}
}

// ---- Telegram ----

func TestTelegram_ClassifiesAnswersThatArriveWithStatus200(t *testing.T) {
	cases := []struct {
		name    string
		body    string
		outcome string
		code    string
		detail  string // part of the (provider-text-free) error, to tell causes apart
	}{
		{"ok true", `{"ok":true}`, domain.ListeningOutcomeSent, "", ""},
		{"ok false is a refusal", `{"ok":false,"description":"chat not found"}`, domain.ListeningOutcomeFailed, domain.NotificationRefused, "ok is false"},
		{"missing ok is unknown", `{}`, domain.ListeningOutcomeUnknown, domain.NotificationNoResponse, "malformed answer"},
		{"not JSON is unknown", `<html>`, domain.ListeningOutcomeUnknown, domain.NotificationNoResponse, "malformed answer"},
		// Cut at the limit it would also fail to parse; "unreadable" shows the size check fired.
		{"oversized answer is unknown", `{"ok":true,"pad":"` + strings.Repeat("x", 70<<10) + `"}`, domain.ListeningOutcomeUnknown, domain.NotificationNoResponse, "unreadable answer"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			srv := serveBody(t, http.StatusOK, c.body)
			err := listening.NewTelegram(tgToken, chatID, srv.URL, time.Second).NotifyLessonReady(context.Background(), domain.LessonReadyNotice{Title: "T"})
			outcome, code := domain.NotificationResult(err)
			if outcome != c.outcome || code != c.code {
				t.Fatalf("%v -> %s/%s, want %s/%s", err, outcome, code, c.outcome, c.code)
			}
			if c.detail != "" && (err == nil || !strings.Contains(err.Error(), c.detail)) {
				t.Fatalf("err = %v, want it to mention %q", err, c.detail)
			}
			if err != nil && (strings.Contains(err.Error(), "description") || strings.Contains(err.Error(), "chat not found")) {
				t.Fatalf("the provider's own text leaked into the error: %v", err)
			}
		})
	}
}

func TestTelegram_ChannelAndTrailingSlash(t *testing.T) {
	fake := listeningfake.NewTelegram(t, tgToken)
	tg := listening.NewTelegram(tgToken, chatID, fake.URL()+"//", time.Second)
	if tg.Channel() != "telegram" {
		t.Fatalf("Channel = %q", tg.Channel())
	}
	if err := tg.NotifyLessonReady(context.Background(), domain.LessonReadyNotice{Title: "T"}); err != nil || len(fake.Messages()) != 1 {
		t.Fatalf("err %v, messages %v", err, fake.Messages())
	}
}

func TestTelegram_AnUnbuildableRequestIsNeverSentAndLeaksNoToken(t *testing.T) {
	// A control character in the token makes the URL unparsable.
	badToken := "123:\x7fsecret"
	err := listening.NewTelegram(badToken, chatID, "http://127.0.0.1:1", time.Second).NotifyLessonReady(context.Background(), domain.LessonReadyNotice{Title: "T"})
	if !errors.Is(err, domain.ErrNotificationNotSent) {
		t.Fatalf("err = %v, want ErrNotificationNotSent", err)
	}
	if strings.Contains(err.Error(), "secret") {
		t.Fatalf("error leaks the token: %v", err)
	}
}

func TestTelegram_RedirectsAreNotFollowed(t *testing.T) {
	target := listeningfake.NewTelegram(t, tgToken)
	redirect := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, target.URL()+r.URL.Path, http.StatusTemporaryRedirect)
	}))
	defer redirect.Close()
	err := listening.NewTelegram(tgToken, chatID, redirect.URL, time.Second).NotifyLessonReady(context.Background(), domain.LessonReadyNotice{Title: "T"})
	outcome, code := domain.NotificationResult(err)
	if outcome != domain.ListeningOutcomeFailed || code != domain.NotificationRefused || len(target.Messages()) != 0 {
		t.Fatalf("redirect: %s/%s, target got %v", outcome, code, target.Messages())
	}
}

// ---- OpenAI response handling ----

func TestOpenAI_UnusableAnswersAreClassifiedAndNeverLeakTheProviderText(t *testing.T) {
	req := domain.ListeningGenerationRequest{Title: "t", Segments: []domain.TranscriptSegment{{Index: 1, Text: "Bonjour."}}}
	msg := func(content string) string {
		return `{"status":"completed","output":[{"type":"message","content":[` + content + `]}]}`
	}
	cases := []struct {
		name   string
		status int
		body   string
		want   error
	}{
		{"non-200", 500, `{"error":"secret provider text"}`, domain.ErrProviderUnavailable},
		{"malformed JSON", 200, `not json secret provider text`, domain.ErrProviderUnavailable},
		{"error object", 200, `{"error":{"type":"server_error","message":"secret provider text"}}`, domain.ErrProviderUnavailable},
		{"incomplete with reason", 200, `{"status":"incomplete","incomplete_details":{"reason":"max_output_tokens"}}`, domain.ErrProviderUnavailable},
		{"incomplete without reason", 200, `{"status":"incomplete"}`, domain.ErrProviderUnavailable},
		{"refusal", 200, msg(`{"type":"refusal","refusal":"secret provider text"}`), domain.ErrProviderUnavailable},
		{"no output at all", 200, `{"status":"completed","output":[]}`, domain.ErrValidation},
		{"only a blank output_text", 200, msg(`{"type":"output_text","text":"  "}`), domain.ErrValidation},
		{"a non-message item is skipped", 200, `{"status":"completed","output":[{"type":"reasoning","content":[{"type":"refusal","refusal":"secret provider text"}]}]}`, domain.ErrValidation},
		{"unknown field in the exercise", 200, msg(`{"type":"output_text","text":"{\"items\":[],\"annotations\":[],\"timestamp\":\"00:01\"}"}`), domain.ErrValidation},
		{"trailing content after the JSON", 200, msg(`{"type":"output_text","text":"{\"items\":[],\"annotations\":[]} {}"}`), domain.ErrValidation},
		{"oversized response", 200, `{"status":"completed","pad":"` + strings.Repeat("x", 65<<10) + `"}`, domain.ErrValidation},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			srv := serveBody(t, c.status, c.body)
			_, err := listening.NewOpenAI("sk-x", "m", srv.URL, time.Second).Generate(context.Background(), req)
			if !errors.Is(err, c.want) {
				t.Fatalf("err = %v, want %v", err, c.want)
			}
			if strings.Contains(err.Error(), "secret provider text") || strings.Contains(err.Error(), "sk-x") {
				t.Fatalf("error leaks: %v", err)
			}
			// An answer that arrived and was unusable is a definite failure.
			if got := domain.PreparationOutcome(err); got != domain.ListeningOutcomeFailed {
				t.Fatalf("outcome = %s, want failed", got)
			}
		})
	}
}

func TestOpenAI_APromptRefusalBesideOutputTextStillCountsAsRefused(t *testing.T) {
	body := `{"status":"completed","output":[{"type":"message","content":[{"type":"output_text","text":"{}"},{"type":"refusal","refusal":"no"}]}]}`
	srv := serveBody(t, 200, body)
	_, err := listening.NewOpenAI("sk-x", "m", srv.URL, time.Second).Generate(context.Background(),
		domain.ListeningGenerationRequest{Title: "t", Segments: []domain.TranscriptSegment{{Index: 1, Text: "Bonjour."}}})
	if !errors.Is(err, domain.ErrProviderUnavailable) {
		t.Fatalf("err = %v, want ErrProviderUnavailable (the refusal wins)", err)
	}
}

func TestOpenAI_AnUnbuildableURLIsAFailureNotAnUnknownOutcome(t *testing.T) {
	_, err := listening.NewOpenAI("sk-x", "m", "http://bad\x7fhost", time.Second).Generate(context.Background(),
		domain.ListeningGenerationRequest{Title: "t", Segments: []domain.TranscriptSegment{{Index: 1, Text: "Bonjour."}}})
	if !errors.Is(err, domain.ErrProviderUnavailable) || errors.Is(err, domain.ErrOutcomeUnknown) || domain.PreparationOutcome(err) != domain.ListeningOutcomeFailed {
		t.Fatalf("err = %v", err)
	}
}
