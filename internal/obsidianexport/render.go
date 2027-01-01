package obsidianexport

import (
	"fmt"
	"maps"
	"regexp"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"
)

const (
	indexNote      = ManagedDir + "/flh-index"
	mistakesNote   = ManagedDir + "/flh-mistakes"
	vocabularyNote = ManagedDir + "/flh-vocabulary"
	weekNote       = ManagedDir + "/flh-week"
	phrasesNote    = ManagedDir + "/flh-saved-phrases"
	starterNote    = ManagedDir + "/flh-starter"
)

func questionNote(id int64) string {
	return fmt.Sprintf("%s/questions/flh-question-%d", ManagedDir, id)
}

func conceptNote(id int64) string {
	return fmt.Sprintf("%s/concepts/flh-concept-%d", ManagedDir, id)
}

// names lists the notes this data produces, without ".md".
func (d *dataset) names() []string {
	out := []string{indexNote, mistakesNote, vocabularyNote, weekNote, phrasesNote, starterNote}
	for _, r := range d.records {
		out = append(out, questionNote(r.EntryID))
	}
	for _, c := range d.concepts {
		out = append(out, conceptNote(c.Concept.ID))
	}
	return out
}

// ---- learner text ----

// minRepeat is the shortest learner text (in characters) whose verbatim
// repetition inside another text withholds that text. Shorter ones, such as a
// single word, are the thing being explained.
const minRepeat = 12

const withheld = "（这段内容原样重复了含学习者原文的文字，默认不导出；用 -include-original 导出。）"

func fold(s string) string {
	return strings.Join(strings.Fields(strings.ToLower(strings.ReplaceAll(s, "’", "'"))), " ")
}

// typed finds the learner's own words inside a record line the workbench
// builds: a dictation attempt, or the rewording of a Writing or Speaking miss.
var typed = regexp.MustCompile(`(?:^Typed:|→) « (.+) »$`)

// edges are the marks a quotation of a sentence commonly drops or adds.
const edges = " .,;:!?…«»“”\""

func key(s string) string { return strings.Trim(fold(s), edges) }

func (d *dataset) learnerTexts() []string {
	// The workbench builds a notebook record's text partly from the item's
	// generated explanation and hint, one per line. Those lines are not the
	// learner's.
	generated := map[int64]map[string]bool{}
	for _, m := range d.mistakes {
		own := map[string]bool{}
		for _, t := range []string{m.ExplanationEN, m.ExplanationZH, deref(m.HintEN), deref(m.HintZH), m.Reference} {
			for _, part := range strings.Split(t, "\n") {
				own[key(part)] = true
			}
		}
		generated[m.EntryID] = own
	}
	set := map[string]bool{}
	addFrom := func(entry int64, texts ...string) {
		for _, t := range texts {
			parts := append(strings.Split(t, "\n"), t)
			for _, line := range strings.Split(t, "\n") {
				if m := typed.FindStringSubmatch(line); m != nil {
					parts = append(parts, m[1])
				}
			}
			for _, part := range parts {
				if f := key(part); utf8.RuneCountInString(f) >= minRepeat && !generated[entry][f] {
					set[f] = true
				}
			}
		}
	}
	add := func(texts ...string) { addFrom(0, texts...) }
	for _, r := range d.records {
		addFrom(r.EntryID, r.OriginalInput, r.OriginalContext)
	}
	for _, m := range d.mistakes {
		add(m.Title, m.Prompt, deref(m.Quote), m.Source.Attempt)
		addFrom(m.EntryID, m.Record.OriginalInput, m.Record.OriginalContext)
	}
	for _, w := range d.words {
		for _, e := range w.Examples {
			if e.Source != nil {
				addFrom(e.EntryID, e.Source.OriginalInput, e.Source.OriginalContext)
			}
		}
	}
	for _, c := range d.week.Corrections {
		add(c.Title)
	}
	for _, p := range d.phrases {
		add(p.Phrase, p.Sentence)
	}
	return slices.Sorted(maps.Keys(set))
}

// ---- Markdown ----

func deref(s *string) string {
	if s == nil {
		return ""
	}
	return *s
}

var escapes = strings.NewReplacer(`\`, `\\`, "[", `\[`, "]", `\]`, "<", "&lt;", ">", "&gt;", "#", `\#`,
	"`", "\\`", "~", `\~`, "%", `\%`, "|", `\|`, "$", `\$`)

// autolink finds the starts of the addresses Markdown turns into links with no
// link syntax at all; bracketing their punctuation (shown as http[:]//) stops
// that. A bare e-mail address is left as it is.
var autolink = regexp.MustCompile(`(?i)(://)|(www)\.|(mailto|xmpp):`)

func defang(s string) string {
	var b strings.Builder
	done := 0
	for _, at := range autolink.FindAllStringIndex(s, -1) {
		m := s[at[0]:at[1]]
		// "www." at the end of a Latin word ("Awww.") starts no address.
		if before, _ := utf8.DecodeLastRuneInString(s[:at[0]]); strings.EqualFold(m, "www.") && unicode.Is(unicode.Latin, before) {
			continue
		}
		b.WriteString(s[done:at[0]])
		if m == "://" {
			b.WriteString("[:]//")
		} else {
			b.WriteString(m[:len(m)-1] + "[" + m[len(m)-1:] + "]")
		}
		done = at[1]
	}
	b.WriteString(s[done:])
	return b.String()
}

// escape makes server text one line that creates no link, embed, tag, comment,
// HTML or code block.
func escape(s string) string {
	s = strings.Map(func(r rune) rune {
		if unicode.IsControl(r) && !unicode.IsSpace(r) {
			return -1
		}
		return r
	}, s)
	return escapes.Replace(defang(strings.Join(strings.Fields(s), " ")))
}

type renderer struct {
	include  bool
	learner  []string
	writable map[string]bool
}

// plain returns text, or the notice that replaces it when it repeats learner
// text and originals are left out.
func (r *renderer) plain(text string) string {
	if !r.include {
		f := fold(text)
		for _, l := range r.learner {
			if strings.Contains(f, l) {
				return withheld
			}
		}
	}
	return text
}

// cutFrom withholds, in addition, a text that is itself a part of one of the
// learner's texts, as an extraction's example sentence often is.
func (r *renderer) cutFrom(text string, own *ownText) string {
	if f := key(text); !r.include && own != nil && utf8.RuneCountInString(f) >= minRepeat &&
		(strings.Contains(fold(own.OriginalInput), f) || strings.Contains(fold(own.OriginalContext), f)) {
		return withheld
	}
	return text
}

// inline is generated or corrected text on one line.
func (r *renderer) inline(text string) string { return escape(r.plain(text)) }

// link points at a note of this export; a note that is not written is named
// without a link.
func (r *renderer) link(note, label string) string {
	if !r.writable[note] {
		return label
	}
	return "[[" + note + "|" + label + "]]"
}

type page struct{ strings.Builder }

func (p *page) line(format string, args ...any) { fmt.Fprintf(p, format+"\n", args...) }

// quote adds text as a quotation block, one escaped line per line.
func (p *page) quote(text string) {
	p.line("")
	for _, l := range strings.Split(strings.TrimRight(text, "\n"), "\n") {
		p.line("%s", strings.TrimRight("> "+escape(l), " "))
	}
}

func (r *renderer) block(p *page, label, text string) {
	if strings.TrimSpace(text) == "" {
		return
	}
	p.line("\n**%s**", label)
	p.quote(r.plain(text))
}

// learnerBlock adds a learner text; callers use it only with include set.
func learnerBlock(p *page, label, text string) {
	if strings.TrimSpace(text) == "" {
		return
	}
	p.line("\n**%s（学习者原文）**", label)
	p.quote(text)
}

func (r *renderer) note(kind string, ids []int64, title string, body *page) string {
	list := make([]string, len(ids))
	for i, id := range ids {
		list[i] = fmt.Sprint(id)
	}
	front := fmt.Sprintf("---\ntype: %s\nsource: FLH\nflh_ids: [%s]\nexport_version: %s\nincludes_original: %t\n---\n",
		kind, strings.Join(list, ", "), Version, r.include)
	rest := "\n# " + title + "\n" + body.String()
	return sign(front, rest)
}

var bases = map[string]string{
	"unreviewed":   "未复核",
	"reviewed":     "已复核",
	"not_reviewed": "这一语言未复核",
	"corrected":    "人工纠正",
	"outdated":     "原文已纠正前的版本，这一语言没有跟着改",
}

var states = map[string]string{
	"unanalyzed": "未分析",
	"unreviewed": "未复核",
	"accepted":   "已接受",
	"corrected":  "已人工纠正",
	"rejected":   "已人工拒绝",
}

func label(m map[string]string, key string) string {
	if v, ok := m[key]; ok {
		return v
	}
	return escape(key)
}

func (r *renderer) question(rec record, concepts []conceptDetail) string {
	p := &page{}
	p.line("")
	p.line("- 记录 %d，时间：%s", rec.EntryID, escape(rec.CreatedAt))
	p.line("- 状态：%s", label(states, rec.State))
	e := rec.effective
	if e != nil {
		version := int64(0)
		if rec.AnalysisVersion != nil {
			version = *rec.AnalysisVersion
		}
		p.line("- 分析 %d（版本 %d，%s，%s）", e.AnalysisID, version, escape(deref(rec.Analyzer)), escape(deref(rec.AnalyzedAt)))
		if e.FeedbackID != nil {
			p.line("- 反馈 %d", *e.FeedbackID)
		}
		if e.Effective != nil {
			p.line("- 类别：%s", escape(e.Effective.Category))
		}
	}
	p.line("\n## 生效解释")
	switch {
	case e == nil:
		p.line("\n尚无解释。")
	case e.Effective == nil:
		p.line("\n这条解释被人工拒绝，没有生效版本。")
	default:
		if e.Resolution == "corrected" {
			p.line("\n**✎ 人工纠正过**（反馈见上）")
		}
		var variants []struct {
			name string
			v    variant
		}
		if e.Variants != nil {
			for _, x := range []struct {
				name string
				v    variant
			}{{"English", e.Variants.EN}, {"中文", e.Variants.ZH}} {
				if strings.TrimSpace(deref(x.v.Text)) != "" {
					variants = append(variants, x)
				}
			}
		}
		main := e.Effective.Explanation
		covered := false
		for _, x := range variants {
			covered = covered || deref(x.v.Text) == main
		}
		if !covered {
			r.block(p, "解释", main)
		}
		for _, x := range variants {
			r.block(p, x.name+"（"+label(bases, x.v.Basis)+"）", deref(x.v.Text))
		}
	}
	p.line("\n## 归到的 Concept\n")
	found := false
	for _, c := range concepts {
		for _, s := range *c.Supporting {
			if s.EntryID == rec.EntryID {
				found = true
				p.line("- %s：%s（单元 %d）", r.link(conceptNote(c.Concept.ID), fmt.Sprintf("Concept %d", c.Concept.ID)), r.inline(c.Concept.Target), s.UnitID)
			}
		}
	}
	if !found {
		p.line("没有。")
	}
	if r.include {
		p.line("\n## 原始问题")
		learnerBlock(p, "问题", rec.OriginalInput)
		learnerBlock(p, "上下文", rec.OriginalContext)
	}
	return r.note("flh-question", []int64{rec.EntryID}, fmt.Sprintf("问题 %d", rec.EntryID), p)
}

func (r *renderer) concept(c conceptDetail, exported map[int64]bool, saved bool) string {
	p := &page{}
	k := c.Concept
	p.line("")
	p.line("- Concept %d，状态：%s", k.ID, escape(k.State))
	p.line("- 目标：%s", r.inline(k.Target))
	p.line("- 教学意图：%s", r.inline(k.Intent))
	if k.Scope != "" {
		p.line("- 范围：%s", r.inline(k.Scope))
	}
	for _, f := range slices.Sorted(maps.Keys(k.Features)) {
		p.line("- %s: %s", r.inline(f), r.inline(k.Features[f]))
	}
	if saved {
		p.line("- 在%s里", r.link(vocabularyNote, "收藏词"))
	}
	p.line("\n## 归到它的问题\n")
	for _, s := range *c.Supporting {
		if exported[s.EntryID] {
			p.line("- %s（单元 %d）", r.link(questionNote(s.EntryID), fmt.Sprintf("问题 %d", s.EntryID)), s.UnitID)
		} else {
			p.line("- 记录 %d（单元 %d）", s.EntryID, s.UnitID)
		}
	}
	if len(*c.Supporting) == 0 {
		p.line("当前没有支持它的单元。")
	}
	return r.note("flh-concept", []int64{k.ID}, fmt.Sprintf("Concept %d", k.ID), p)
}

func (r *renderer) mistakes(items []mistake, exported map[int64]bool) string {
	p := &page{}
	ids := []int64{}
	if len(items) == 0 {
		p.line("\n没有错题记录。")
	}
	for _, m := range items {
		ids = append(ids, m.EntryID)
		p.line("\n## 记录 %d（%s）\n", m.EntryID, escape(m.Skill))
		if exported[m.EntryID] {
			p.line("- %s", r.link(questionNote(m.EntryID), fmt.Sprintf("问题 %d", m.EntryID)))
		}
		p.line("- 保存时间：%s", escape(m.SavedAt))
		p.line("- capture：%s", r.inline(m.CaptureID))
		p.line("- 来源：%s %d，第 %d 项", escape(m.Source.Type), m.Source.RecordID, m.Source.Item)
		if m.SourceStatus != "resolved" {
			p.line("- 来源状态：%s（原题读不到）", escape(m.SourceStatus))
		}
		if m.Category != "" {
			p.line("- 类别：%s", r.inline(m.Category))
		}
		if m.Retry.Marked {
			p.line("- 待重练（%s 标记）", escape(deref(m.Retry.Since)))
		}
		if r.include {
			learnerBlock(p, "标题", m.Title)
			learnerBlock(p, "题目", m.Prompt)
			learnerBlock(p, "引用的原话", deref(m.Quote))
			learnerBlock(p, "当时的作答", m.Source.Attempt)
			learnerBlock(p, "记录内容", m.Record.OriginalInput)
			learnerBlock(p, "记录上下文", m.Record.OriginalContext)
		}
		origin := "编写"
		if m.Origin == "generated" {
			origin = "生成：" + escape(m.Generator)
		}
		r.block(p, "参考答案（"+origin+"）", m.Reference)
		r.block(p, "Explanation", m.ExplanationEN)
		r.block(p, "解释", m.ExplanationZH)
		r.block(p, "Hint", deref(m.HintEN))
		r.block(p, "提示", deref(m.HintZH))
	}
	return r.note("flh-mistakes", ids, "错题", p)
}

func (r *renderer) vocabulary(words []word, exported, noted map[int64]bool) string {
	p := &page{}
	ids := []int64{}
	if len(words) == 0 {
		p.line("\n没有收藏词。")
	}
	for _, w := range words {
		ids = append(ids, w.ConceptID)
		title := ""
		if w.Concept != nil {
			title = "：" + r.inline(w.Concept.Target)
		}
		p.line("\n## Concept %d%s\n", w.ConceptID, title)
		if noted[w.ConceptID] {
			p.line("- %s", r.link(conceptNote(w.ConceptID), fmt.Sprintf("Concept %d", w.ConceptID)))
		}
		p.line("- 收藏时间：%s", escape(w.SavedAt))
		for _, e := range w.Examples {
			p.line("\n### 单元 %d\n", e.UnitID)
			question := fmt.Sprintf("记录 %d", e.EntryID)
			if exported[e.EntryID] {
				question = r.link(questionNote(e.EntryID), fmt.Sprintf("问题 %d", e.EntryID))
			}
			p.line("- 出自 %s；抽取 %d（版本 %d）；状态：%s", question, e.ExtractionID, e.ExtractionVersion, escape(e.Status))
			if e.Extractor != nil {
				p.line("- 生成者：%s", escape(*e.Extractor))
			}
			if e.Term != nil {
				p.line("- 词：%s", r.inline(*e.Term))
			}
			en, zh := deref(e.Meanings.EN), deref(e.Meanings.ZH)
			if en == "" && zh == "" {
				r.block(p, "释义", deref(e.Meaning))
			}
			r.block(p, "Meaning", en)
			r.block(p, "释义", zh)
			r.block(p, "例句", r.cutFrom(deref(e.Sentence), e.Source))
			if r.include && e.Source != nil {
				learnerBlock(p, "当时的问题", e.Source.OriginalInput)
				learnerBlock(p, "上下文", e.Source.OriginalContext)
			}
		}
	}
	return r.note("flh-vocabulary", ids, "收藏词", p)
}

func (r *renderer) week(w week) string {
	p := &page{}
	p.line("")
	p.line("- 时间段：%s 到 %s（时区 %s）", escape(w.From), escape(w.To), escape(w.Zone))
	var read []string
	for _, k := range slices.Sorted(maps.Keys(w.Sources)) {
		if w.Sources[k] {
			read = append(read, escape(k))
		}
	}
	p.line("- 数据来源：%s", strings.Join(read, "、"))
	p.line("\n| 日期 | 产出练习 | 复习 | 自己改正 | 模型反馈 |\n| --- | --- | --- | --- | --- |")
	row := func(name string, c weekCounts) {
		p.line("| %s | %d | %d | %d | %d |", name, c.Production, c.Reviewed, c.OwnCorrections, c.ProviderFeedback)
	}
	for _, d := range w.Days {
		row(escape(d.Day), d.weekCounts)
	}
	row("合计", w.Totals)
	if len(w.Corrections) > 0 {
		p.line("\n## 自己的改正\n")
	}
	for _, c := range w.Corrections {
		var where string
		if c.Skill == "speaking" {
			where = fmt.Sprintf("练习 %d，take %d（第 %d 次）", c.ExerciseID, c.TakeID, c.TakeNumber)
		} else {
			where = fmt.Sprintf("任务 %d", c.TaskID)
		}
		title := ""
		if r.include && c.Title != "" {
			title = "：" + escape(c.Title)
		}
		p.line("- %s %s，%s，版本 %d（改自版本 %d）%s", escape(c.Day), escape(c.Skill), where, c.Version, c.PriorVersion, title)
	}
	// Exercise and task ids are different sequences: they stay with their rows.
	return r.note("flh-week", nil, "本周练习", p)
}

// starterPartOf names the starter course day and part a saved phrase's lesson
// belongs to ("" when none).
func starterPartOf(days []starterDay, p savedPhrase) (int, string) {
	if p.SourceLessonID == nil {
		return 0, ""
	}
	for _, d := range days {
		switch {
		case p.SourceKind == "reading" && d.Reading.LessonID != nil && *d.Reading.LessonID == *p.SourceLessonID:
			return d.Day, "阅读"
		case p.SourceKind == "listening" && d.Listening.MaterialID != nil && *d.Listening.MaterialID == *p.SourceLessonID:
			return d.Day, "听力"
		}
	}
	return 0, ""
}

func (r *renderer) phrases(d *dataset) string {
	p := &page{}
	ids := []int64{}
	switch {
	case d.phrases == nil:
		p.line("\n这个服务器没有提供直接收藏的词（GET /saved-phrases 不可用）。")
	case len(d.phrases) == 0:
		p.line("\n没有直接收藏的词。")
	default:
		p.line("\n在阅读或听力文本里直接收藏的词，共 %d 个；已移除的不列出。", len(d.phrases))
	}
	for _, s := range d.phrases {
		ids = append(ids, s.ID)
		p.line("\n## 收藏 %d\n", s.ID)
		version := "版本已不存在"
		if s.SourceVersion != nil {
			version = fmt.Sprintf("第 %d 版", *s.SourceVersion)
		}
		switch s.SourceKind {
		case "reading":
			lesson := "阅读课（已不存在）"
			if s.SourceLessonID != nil {
				lesson = fmt.Sprintf("阅读课 %d", *s.SourceLessonID)
			}
			p.line("- 来源：%s，%s（文本 %d），段落 %s", lesson, version, s.SourceID, escape(s.SourcePosition))
		case "listening":
			lesson := "听力材料（已不存在）"
			if s.SourceLessonID != nil {
				lesson = fmt.Sprintf("听力材料 %d", *s.SourceLessonID)
			}
			p.line("- 来源：%s，%s（文本 %d），第 %s 行", lesson, version, s.SourceID, escape(s.SourcePosition))
		default:
			p.line("- 来源：%s %d，%s", escape(s.SourceKind), s.SourceID, escape(s.SourcePosition))
		}
		if day, part := starterPartOf(d.starter, s); day > 0 {
			p.line("- %s", r.link(starterNote, fmt.Sprintf("入门课第 %d 天%s", day, part)))
		}
		p.line("- 收藏时间：%s", escape(s.SavedAt))
		if s.ChangedAt != "" && s.ChangedAt != s.SavedAt {
			p.line("- 移除后又收藏：%s", escape(s.ChangedAt))
		}
		if r.include {
			learnerBlock(p, "词", s.Phrase)
			learnerBlock(p, "句子", s.Sentence)
		}
	}
	return r.note("flh-saved-phrases", ids, "直接收藏的词", p)
}

func (r *renderer) starter(days []starterDay) string {
	p := &page{}
	ids := []int64{}
	if days == nil {
		p.line("\n这个服务器没有提供入门课（GET /starter-course 不可用）。")
		return r.note("flh-starter", ids, "入门课", p)
	}
	for _, d := range days {
		if d.Done {
			ids = append(ids, int64(d.Day))
		}
	}
	p.line("\n共 %d 天，做过 %d 天。“做过”和工作台入门课页面的规则一样：这一天的阅读、听力或写作有你的动作（保存的错题、收藏的词、写作草稿）。导入或移除课程不算。", len(days), len(ids))
	p.line("\n| 天 | 级别 | 主题 | 做过 | 阅读最近 | 听力最近 | 写作最近 |\n| --- | --- | --- | --- | --- | --- | --- |")
	at := func(s *string) string {
		if s == nil {
			return "—"
		}
		return escape(*s)
	}
	for _, d := range days {
		done := "—"
		if d.Done {
			done = "✓"
		}
		p.line("| %d | %s | %s | %s | %s | %s | %s |", d.Day, escape(d.Level), escape(d.ThemeZH), done, at(d.Reading.Last), at(d.Listening.Last), at(d.Writing.Last))
	}
	return r.note("flh-starter", ids, "入门课", p)
}

func (r *renderer) index(d *dataset) string {
	p := &page{}
	p.line("\n这个目录由 FLH 的 obsidian-export 生成。改过的笔记不会再被覆盖。")
	p.line("")
	p.line("- %s（%d 条）", r.link(mistakesNote, "错题"), len(d.mistakes))
	p.line("- %s（%d 个）", r.link(vocabularyNote, "收藏词"), len(d.words))
	p.line("- %s", r.link(weekNote, "本周练习"))
	p.line("- %s（%d 个）", r.link(phrasesNote, "直接收藏的词"), len(d.phrases))
	done := 0
	for _, s := range d.starter {
		if s.Done {
			done++
		}
	}
	p.line("- %s（做过 %d 天）", r.link(starterNote, "入门课"), done)
	p.line("\n## 问题和解释\n")
	for _, rec := range d.records {
		p.line("- %s：%s，%s", r.link(questionNote(rec.EntryID), fmt.Sprintf("问题 %d", rec.EntryID)), escape(rec.CreatedAt), label(states, rec.State))
	}
	p.line("\n## Concept\n")
	for _, c := range d.concepts {
		p.line("- %s：%s", r.link(conceptNote(c.Concept.ID), fmt.Sprintf("Concept %d", c.Concept.ID)), r.inline(c.Concept.Target))
	}
	return r.note("flh-index", nil, "FLH 索引", p)
}

// render returns every note of the export, keyed by name without ".md".
// writable names the notes that will exist, which alone may be linked to.
func render(d *dataset, include bool, writable map[string]bool) map[string]string {
	r := &renderer{include: include, learner: d.learnerTexts(), writable: writable}
	exported, noted, saved := map[int64]bool{}, map[int64]bool{}, map[int64]bool{}
	for _, rec := range d.records {
		exported[rec.EntryID] = true
	}
	for _, c := range d.concepts {
		noted[c.Concept.ID] = true
	}
	for _, w := range d.words {
		saved[w.ConceptID] = true
	}
	out := map[string]string{
		indexNote:      r.index(d),
		mistakesNote:   r.mistakes(d.mistakes, exported),
		vocabularyNote: r.vocabulary(d.words, exported, noted),
		weekNote:       r.week(d.week),
		phrasesNote:    r.phrases(d),
		starterNote:    r.starter(d.starter),
	}
	for _, rec := range d.records {
		out[questionNote(rec.EntryID)] = r.question(rec, d.concepts)
	}
	for _, c := range d.concepts {
		out[conceptNote(c.Concept.ID)] = r.concept(c, exported, saved[c.Concept.ID])
	}
	return out
}
