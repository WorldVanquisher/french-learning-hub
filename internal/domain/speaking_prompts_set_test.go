package domain

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// The embedded set is append-only for started work: an exercise stores the
// wording it was started with and pack_status compares that wording's
// fingerprint with the set. Editing a published prompt's wording turns every
// started exercise of it into "changed" (practising the new wording needs a
// migration, docs/plans/SPEAKING-PROMPT-REVISIONS.md). So each published
// prompt's fingerprint is pinned here, in set order. A new prompt is a new id
// appended with its fingerprint; an edit to a pinned one must be a deliberate
// decision, not a side effect.
var publishedSpeakingFingerprints = []struct{ id, fingerprint string }{
	{"sp-invitation-reponse", "f9a94e5fce7b8a9cb6b46601fe2d23d22c4fa0e69be97d1ee54654f308dd6cec"},
	{"sp-demande-renseignements", "100a1469f862c5c4026e3edb4ceaa9d9e7f360866218900516447ac889c1ba1c"},
	{"sp-changement-programme", "6b6a7e455be5c41b46055f6214a9d86f9f38fe5d7cd107e55594dd969bf8de9e"},
	// F38C-002: machine-written, unreviewed (A2, B1, B2).
	{"sp-voisin-colis", "5929062aa5d0d252d06f7010c335a718ac4cc90325aefee320f3d33dd0ebd0b9"},
	{"sp-reservation-restaurant", "9f24a10cfb652cfb01976232ce2ed4cf8d06d44d2b582e3356338b59fda81df3"},
	{"sp-objet-perdu", "e83d8edac170dbe55e8a2d85e58c00075266c30e6bf3ebacabd2e21e3fdfdb89"},
	{"sp-proposer-cinema", "9edf10a9ba5cc704f9288ce2808a2c7e12afd07cb9d7bcad80ac95bca4503a34"},
	{"sp-raconter-week-end", "5f10b1a93ae74fec8167425bdf3bc9419f5875e5e2e908375e91e654eff671ca"},
	{"sp-reclamation-commande", "87c1e87af4054aae5315646ac667424216f23e5f902a73f874476641c974d9f0"},
	{"sp-conseils-visite", "d9edf72c59e7e60c1cce8458280e6666637187b34570f4c07914d25b3156fa30"},
	{"sp-avis-teletravail", "9981bf093aa83ad73ce83a02f297590619f039c2c321089661a9fe21151e50fb"},
	{"sp-probleme-voyage", "4770d89d6011379dcd5ea5285045d7c633123294ae7f8de011c42cbaf488eada"},
	{"sp-benevolat-renseignements", "adc06e8bfff50dd94715853c03a7877df14081a517275649c134c384ce34c1ae"},
	{"sp-voitures-centre-ville", "08b88d3a6f172a713736689da7be7e0358c274599fa40185cb5fa16661b58eae"},
	{"sp-recommander-livre", "dd492701dccac7d869795e844259d3eb3b0979e93b1bff7df6e19d761de09b70"},
	{"sp-chauffage-proprietaire", "af03aeb680207e12499a3df5d487c10c23e7068074730515f4bcdeb78f784817"},
	{"sp-changer-habitude", "72e9ff83f17c7f6e1be2baf3a5eaa571d6733d6758f47331c7851a2a82cf3b67"},
	{"sp-idee-fete-equipe", "fba88f85df130555ba05aa3c378847442a960b6599c423c3d0d0ccc65854a19a"},
}

func embeddedSpeakingPrompts(t *testing.T) ([]byte, SpeakingPromptSet) {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join("..", "speaking", "prompts", "speaking_prompts_v1.json"))
	if err != nil {
		t.Fatal(err)
	}
	set, err := ParseSpeakingPrompts(raw)
	if err != nil {
		t.Fatal(err)
	}
	return raw, set
}

func TestEmbeddedSpeakingPromptsKeepPublishedWording(t *testing.T) {
	_, set := embeddedSpeakingPrompts(t)
	if len(set.Prompts) != len(publishedSpeakingFingerprints) {
		t.Fatalf("prompts = %d, pinned = %d: pin a new prompt's fingerprint when you add it", len(set.Prompts), len(publishedSpeakingFingerprints))
	}
	for i, want := range publishedSpeakingFingerprints {
		p := set.Prompts[i]
		if p.ID != want.id || p.Fingerprint() != want.fingerprint {
			t.Errorf("prompt %d = %s %s, want %s %s", i, p.ID, p.Fingerprint(), want.id, want.fingerprint)
		}
	}
}

// The prompts after the first three are machine-written and unreviewed, like
// the starter course: each says so, carries an English and a Chinese brief, and
// together they cover A2, B1 and B2.
func TestEmbeddedSpeakingPromptsMarkMachineWrittenOnes(t *testing.T) {
	_, set := embeddedSpeakingPrompts(t)
	levels := map[string]int{}
	for i, p := range set.Prompts {
		if i < 3 {
			if p.Authorship != "" || p.BriefEN != "" || p.BriefZH != "" {
				t.Errorf("%s: the original prompts keep their fields: %+v", p.ID, p)
			}
			continue
		}
		if p.Authorship != SpeakingPromptMachineUnreviewed || p.BriefEN == "" || p.BriefZH == "" {
			t.Errorf("%s: authorship %q, briefs %q / %q", p.ID, p.Authorship, p.BriefEN, p.BriefZH)
		}
		levels[p.StyleLevel]++
	}
	if n := len(set.Prompts) - 3; n < 12 || n > 18 {
		t.Errorf("machine-written prompts = %d, want about fifteen", n)
	}
	for _, l := range []string{"A2", "B1", "B2"} {
		if levels[l] < 4 {
			t.Errorf("level %s has %d prompts (%v)", l, levels[l], levels)
		}
	}
	if len(levels) != 3 {
		t.Errorf("levels = %v, want only A2, B1 and B2", levels)
	}
}

func TestParseSpeakingPromptsRefusesBadAuthorship(t *testing.T) {
	raw, _ := embeddedSpeakingPrompts(t)
	var generic map[string]any
	if err := json.Unmarshal(raw, &generic); err != nil {
		t.Fatal(err)
	}
	for name, edit := range map[string]func(p map[string]any){
		"unknown authorship":  func(p map[string]any) { p["authorship"] = "reviewed" },
		"no English brief":    func(p map[string]any) { delete(p, "brief_en") },
		"blank Chinese brief": func(p map[string]any) { p["brief_zh"] = "  " },
		"oversized brief":     func(p map[string]any) { p["brief_en"] = strings.Repeat("a", 301) },
		"no briefs":           func(p map[string]any) { delete(p, "brief_en"); delete(p, "brief_zh") },
	} {
		var copy map[string]any
		_ = json.Unmarshal(raw, &copy)
		edit(copy["prompts"].([]any)[len(copy["prompts"].([]any))-1].(map[string]any))
		bad, _ := json.Marshal(copy)
		if _, err := ParseSpeakingPrompts(bad); !errors.Is(err, ErrValidation) {
			t.Errorf("%s accepted: %v", name, err)
		}
	}
	// An authored prompt with no authorship and no briefs stays valid (the
	// original three and the workbook sets).
	first := generic["prompts"].([]any)[0].(map[string]any)
	if _, ok := first["authorship"]; ok {
		t.Fatalf("first prompt has authorship: %v", first)
	}
}
