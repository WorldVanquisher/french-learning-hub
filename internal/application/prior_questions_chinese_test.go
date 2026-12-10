package application

import (
	"os"
	"reflect"
	"sort"
	"strings"
	"testing"
)

// The five records of the FLH-158 review (finding R1).
var priorChineseRecords = []string{
	"为什么depuis后面用现在时？",
	"这里为什么要用现在时",
	"manger 的变位",
	"为什么 bonjour",
	"为什么 au revoir",
}

func TestPriorQuestionsChineseRewordedQuestionIsFound(t *testing.T) {
	r := priorFind(t, "为什么用现在时", priorChineseRecords...)
	got := priorIDs(r)
	sort.Slice(got, func(i, j int) bool { return got[i] < got[j] })
	if !reflect.DeepEqual(got, []int64{1, 2}) {
		t.Fatalf("records %v, want 1 and 2; terms %v", priorIDs(r), r.Terms)
	}
}

func TestPriorQuestionsChineseQuestionWordsNeverListARecordAlone(t *testing.T) {
	wantPriorIDs(t, priorFind(t, "为什么 manger 要变位", priorChineseRecords...), 3)
	texts := []string{"这个词怎么读", "那个词的意思", "pour 和 par 的区别", "虚拟式的区别是什么", "请问一下这里可以吗"}
	// Only « 虚拟式 » says what the question is about.
	wantPriorIDs(t, priorFind(t, "请问这个虚拟式是什么意思", texts...), 4)
}

// « 不能 » and « 不用 » say how a question is asked, not what about.
func TestPriorQuestionsNegatedModalsNeverListARecordAlone(t *testing.T) {
	wantPriorIDs(t, priorFind(t, "为什么不能用 depuis", "晚上不能说 bonjour", "depuis 后面接什么"), 2)
	wantPriorIDs(t, priorFind(t, "条件句里为什么不用将来时", "为什么 bonjour 不用晚上说", "条件句的写法"), 2)
}

// The same question comes first, whatever else a newer record also holds.
func TestPriorQuestionsSameChineseQuestionComesFirst(t *testing.T) {
	r := priorFind(t, "为什么用现在时？",
		"为什么用现在时",
		"老师问为什么用现在时：现在，在时，用现",
		"为什么用现在时呢，我不懂",
		"用现金还是现在付，在时间上有区别吗",
	)
	if got := priorIDs(r); len(got) != 4 || got[0] != 1 || got[3] != 4 {
		t.Fatalf("records %v, want the same question first and the scattered pairs last", got)
	}
}

// A run found unbroken ranks above the same pairs found apart.
func TestPriorQuestionsUnbrokenChineseComesBeforeScatteredPairs(t *testing.T) {
	wantPriorIDs(t, priorFind(t, "条件式过去时", "条件式过去时怎么变", "条件，件式，式过，过去，去时"), 1, 2)
}

// A question of question words only is still a question.
func TestPriorQuestionsAllWeakChineseQueryStillSearches(t *testing.T) {
	wantPriorIDs(t, priorFind(t, "为什么", priorChineseRecords...), 5, 4, 2, 1)
	wantPriorIDs(t, priorFind(t, "怎么说", "bonjour 怎么说", "怎么", "无关"), 1, 2)
}

// A long Chinese sentence must not outvote the French word the question is about.
func TestPriorQuestionsFrenchWordIsNotOutvotedByChinesePairs(t *testing.T) {
	r := priorFind(t, "depuis 过去完成状态怎么表达",
		"depuis 状态",
		"过去完成状态表达",
	)
	if got := priorIDs(r); len(got) != 2 || got[0] != 1 {
		t.Fatalf("records %v, want the record with depuis first", got)
	}
}

// French words are taken before Chinese pairs when a question has too many.
func TestPriorQuestionsLongChineseTextKeepsTheFrenchWords(t *testing.T) {
	query := "昨天老师批改作业时划掉了我写的整段内容并且在旁边留下很长评语让我重新思考动词时态搭配问题 depuis"
	r := priorFind(t, query, "depuis")
	if len(r.Terms) != PriorQuestionsMaxTerms || !r.TermsTruncated {
		t.Fatalf("terms %d truncated %v", len(r.Terms), r.TermsTruncated)
	}
	wantPriorIDs(t, r, 1)
	if r.Terms[len(r.Terms)-1] != "depuis" {
		t.Fatalf("terms stay in the order of the question: %v", r.Terms)
	}
}

func TestPriorQuestionsChineseTerms(t *testing.T) {
	r := priorFind(t, "现在时 现在 的 depuis后面")
	if want := []string{"现在", "在时", "depuis", "后面"}; !reflect.DeepEqual(r.Terms, want) {
		t.Fatalf("terms %v, want %v", r.Terms, want)
	}
}

// The list in docs/ARCHITECTURE.md §3.10 is the list in the code.
func TestPriorQuestionsChineseWeakListIsDocumented(t *testing.T) {
	doc, err := os.ReadFile("../../docs/ARCHITECTURE.md")
	if err != nil {
		t.Fatal(err)
	}
	_, after, ok := strings.Cut(string(doc), "```text prior-questions-weak-chinese\n")
	block, _, closed := strings.Cut(after, "```")
	if !ok || !closed {
		t.Fatal("docs/ARCHITECTURE.md has no prior-questions-weak-chinese block")
	}
	if got := strings.Fields(block); !reflect.DeepEqual(got, priorWeakChinese) {
		t.Fatalf("documented list\n%v\ncode\n%v", got, priorWeakChinese)
	}
}

func TestPriorQuestionsMatchesLigaturesWrittenAsTwoLetters(t *testing.T) {
	texts := []string{"le cœur", "ma soeur", "ex æquo", "le coeur", "ma SŒUR", "ex aequo"}
	for _, c := range []struct {
		query string
		want  []int64
	}{
		{"coeur", []int64{4, 1}}, {"cœur", []int64{4, 1}}, {"Cœur", []int64{4, 1}},
		{"soeur", []int64{5, 2}}, {"sœur", []int64{5, 2}},
		{"aequo", []int64{6, 3}}, {"æquo", []int64{6, 3}}, {"ÆQUO", []int64{6, 3}},
	} {
		wantPriorIDs(t, priorFind(t, c.query, texts...), c.want...)
	}
}

// Asking for an explanation says nothing about what is to be explained.
func TestPriorQuestionsExplainIsAWeakWord(t *testing.T) {
	texts := []string{"depuis", "Peux-tu m'expliquer le subjonctif ?"}
	wantPriorIDs(t, priorFind(t, "peux-tu m'expliquer depuis", texts...), 1)
	for _, w := range []string{"explique", "expliques", "expliquez", "explain", "explains", "解释"} {
		wantPriorIDs(t, priorFind(t, w+" depuis", "depuis", w+" ceci"), 1)
	}
}

// "Same question" counts the one-character words the tokens drop.
func TestPriorQuestionsSameQuestionCountsOneCharacterWords(t *testing.T) {
	// 1 is the question asked; 2 differs by one character and is newer.
	wantPriorIDs(t, priorFind(t, "pour 和 par ?", "Pour 和 par", "pour 或 par"), 1, 2)
}

// Chinese punctuation and spacing do not make it another question.
func TestPriorQuestionsSameChineseQuestionIgnoresPunctuationAndSpacing(t *testing.T) {
	for _, written := range []string{"为什么，用现在时？", "为什么 用现在时"} {
		wantPriorIDs(t, priorFind(t, "为什么用现在时", written, "为什么用现在时呢"), 1, 2)
		wantPriorIDs(t, priorFind(t, written, "为什么用现在时", "为什么用现在时呢"), 1, 2)
	}
}
