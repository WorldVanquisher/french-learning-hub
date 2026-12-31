package dictionary

import "strings"

// The table of common irregular verbs and adjectives behind RuleIrregularVerb
// and RuleIrregularAdjective. Each verb names its present (the six persons),
// past participles, imperfect stem, future stem (the conditional shares it),
// subjunctive and present participle, and a few simple-past forms; the
// imperfect, future and conditional endings are added here. A derived verb
// (comprendre from prendre) is its prefix plus every form of its base.

type verbSpec struct {
	lemma, present, participles, imperfect, future, subjunctive, presentParticiple, extra string
}

var irregularVerbs = []verbSpec{
	{"être", "suis es est sommes êtes sont", "été", "ét", "ser", "sois soit soyons soyez soient", "étant", "fus fut furent"},
	{"avoir", "ai as a avons avez ont", "eu eue eus eues", "av", "aur", "aie aies ait ayons ayez aient", "ayant", "eut eurent"},
	{"aller", "vais vas va allons allez vont", "allé allée allés allées", "all", "ir", "aille ailles aillent", "allant", "alla"},
	{"faire", "fais fait faisons faites font", "fait faite faits faites", "fais", "fer", "fasse fasses fassions fassiez fassent", "faisant", "fit firent"},
	{"pouvoir", "peux peut pouvons pouvez peuvent puis", "pu", "pouv", "pourr", "puisse puisses puissions puissiez puissent", "pouvant", "put"},
	{"vouloir", "veux veut voulons voulez veulent", "voulu", "voul", "voudr", "veuille veuilles veuillent veuillez", "voulant", "voulut"},
	{"devoir", "dois doit devons devez doivent", "dû due dus dues", "dev", "devr", "doive doives", "devant", "dut"},
	{"savoir", "sais sait savons savez savent", "su", "sav", "saur", "sache saches sachions sachiez sachent", "sachant", "sut"},
	{"venir", "viens vient venons venez viennent", "venu venue venus venues", "ven", "viendr", "vienne viennes", "venant", "vint vinrent"},
	{"tenir", "tiens tient tenons tenez tiennent", "tenu tenue tenus tenues", "ten", "tiendr", "tienne tiennes", "tenant", "tint"},
	{"prendre", "prends prend prenons prenez prennent", "pris prise prises", "pren", "prendr", "prenne prennes", "prenant", "prit prirent"},
	{"mettre", "mets met mettons mettez mettent", "mis mise mises", "mett", "mettr", "mette mettes", "mettant", "mit mirent"},
	{"dire", "dis dit disons dites disent", "dit dite dits dites", "dis", "dir", "dise dises", "disant", "dit dirent"},
	{"voir", "vois voit voyons voyez voient", "vu vue vus vues", "voy", "verr", "voie voies", "voyant", "vit virent"},
	{"écrire", "écris écrit écrivons écrivez écrivent", "écrit écrite écrits écrites", "écriv", "écrir", "écrive écrives", "écrivant", "écrivit"},
	{"lire", "lis lit lisons lisez lisent", "lu lue lus lues", "lis", "lir", "lise lises", "lisant", "lut"},
	{"partir", "pars part partons partez partent", "parti partie partis parties", "part", "partir", "parte partes", "partant", "partit"},
	{"sortir", "sors sort sortons sortez sortent", "sorti sortie sortis sorties", "sort", "sortir", "sorte sortes", "sortant", "sortit"},
	{"dormir", "dors dort dormons dormez dorment", "dormi", "dorm", "dormir", "dorme dormes", "dormant", "dormit"},
	{"servir", "sers sert servons servez servent", "servi servie servis servies", "serv", "servir", "serve serves", "servant", "servit"},
	{"sentir", "sens sent sentons sentez sentent", "senti sentie", "sent", "sentir", "sente sentes", "sentant", "sentit"},
	{"ouvrir", "ouvre ouvres ouvrons ouvrez ouvrent", "ouvert ouverte ouverts ouvertes", "ouvr", "ouvrir", "", "ouvrant", "ouvrit"},
	{"offrir", "offre offres offrons offrez offrent", "offert offerte offerts offertes", "offr", "offrir", "", "offrant", "offrit"},
	{"accueillir", "accueille accueilles accueillons accueillez accueillent", "accueilli accueillie accueillis", "accueill", "accueiller", "", "accueillant", ""},
	{"connaître", "connais connaît connaissons connaissez connaissent", "connu connue connus connues", "connaiss", "connaîtr", "connaisse connaisses", "connaissant", "connut"},
	{"croire", "crois croit croyons croyez croient", "cru crue", "croy", "croir", "croie croies", "croyant", "crut"},
	{"boire", "bois boit buvons buvez boivent", "bu bue", "buv", "boir", "boive boives", "buvant", "but"},
	{"cevoir", "çois çoit cevons cevez çoivent", "çu çue çus çues", "cev", "cevr", "çoive çoives", "cevant", "çut"}, // only as recevoir, décevoir, apercevoir
	{"vivre", "vis vit vivons vivez vivent", "vécu vécue", "viv", "vivr", "vive vives", "vivant", "vécut"},
	{"suivre", "suis suit suivons suivez suivent", "suivi suivie suivis suivies", "suiv", "suivr", "suive suives", "suivant", "suivit"},
	{"falloir", "faut", "fallu", "fall", "faudr", "faille", "", "fallut"},
	{"pleuvoir", "pleut", "plu", "pleuv", "pleuvr", "pleuve", "pleuvant", "plut"},
	{"valoir", "vaux vaut valons valez valent", "valu", "val", "vaudr", "vaille vailles", "valant", "valut"},
	{"plaire", "plais plaît plaisons plaisez plaisent", "plu", "plais", "plair", "plaise plaises", "plaisant", "plut"},
	{"suffire", "suffis suffit suffisons suffisez suffisent", "suffi", "suffis", "suffir", "suffise", "suffisant", "suffit"},
	{"courir", "cours court courons courez courent", "couru", "cour", "courr", "coure coures", "courant", "courut"},
	{"mourir", "meurs meurt mourons mourez meurent", "mort morte morts mortes", "mour", "mourr", "meure meures", "mourant", "mourut"},
	{"naître", "nais naît naissons naissez naissent", "né née nés nées", "naiss", "naîtr", "naisse", "naissant", "naquit"},
	{"asseoir", "assieds assied asseyons asseyez asseyent", "assis assise assises", "assey", "assiér", "asseye asseyes", "asseyant", "assit"},
	{"envoyer", "", "", "", "enverr", "", "", ""},  // only the future is irregular
	{"prévoir", "", "", "", "prévoir", "", "", ""}, // its future is not voir's
}

// derivedVerbs: derived lemma -> base lemma; the prefix is what the derived lemma adds.
var derivedVerbs = [][2]string{
	{"apprendre", "prendre"}, {"comprendre", "prendre"}, {"reprendre", "prendre"}, {"surprendre", "prendre"},
	{"devenir", "venir"}, {"revenir", "venir"}, {"convenir", "venir"}, {"prévenir", "venir"}, {"souvenir", "venir"},
	{"obtenir", "tenir"}, {"appartenir", "tenir"}, {"contenir", "tenir"}, {"maintenir", "tenir"}, {"retenir", "tenir"},
	{"permettre", "mettre"}, {"promettre", "mettre"}, {"remettre", "mettre"}, {"admettre", "mettre"},
	{"décrire", "écrire"}, {"reconnaître", "connaître"}, {"couvrir", "ouvrir"}, {"découvrir", "ouvrir"},
	{"prévoir", "voir"}, {"revoir", "voir"}, {"repartir", "partir"}, {"ressentir", "sentir"}, {"relire", "lire"},
	{"recevoir", "cevoir"}, {"décevoir", "cevoir"}, {"apercevoir", "cevoir"}, {"renvoyer", "envoyer"},
}

// irregularAdjectives: form -> base word, for what the feminine and plural rules miss.
var irregularAdjectives = map[string]string{
	"nouvel": "nouveau", "bel": "beau", "vieil": "vieux", "vieille": "vieux", "vieilles": "vieux",
	"tous": "tout", "folle": "fou", "folles": "fou", "fraîche": "frais", "fraîches": "frais",
	"longue": "long", "longues": "long", "grecque": "grec", "sèche": "sec", "sèches": "sec",
}

type irregularLemma struct{ lemma, rule string }

// irregular maps a form to its base words; built once.
var irregular = buildIrregular()

func verbForms(v verbSpec) []string {
	var out []string
	out = append(out, strings.Fields(v.present)...)
	out = append(out, strings.Fields(v.participles)...)
	out = append(out, strings.Fields(v.subjunctive)...)
	out = append(out, strings.Fields(v.presentParticiple)...)
	out = append(out, strings.Fields(v.extra)...)
	if v.imperfect != "" {
		for _, e := range []string{"ais", "ait", "ions", "iez", "aient"} {
			out = append(out, v.imperfect+e)
		}
	}
	if v.future != "" {
		for _, e := range []string{"ai", "as", "a", "ons", "ez", "ont", "ais", "ait", "ions", "iez", "aient"} {
			out = append(out, v.future+e)
		}
	}
	return out
}

func buildIrregular() map[string][]irregularLemma {
	m := map[string][]irregularLemma{}
	add := func(form, lemma, rule string) {
		for _, l := range m[form] {
			if l.lemma == lemma {
				return
			}
		}
		m[form] = append(m[form], irregularLemma{lemma, rule})
	}
	base := map[string][]string{}
	for _, v := range irregularVerbs {
		forms := verbForms(v)
		base[v.lemma] = forms
		if v.lemma == "cevoir" {
			continue
		}
		for _, f := range forms {
			add(f, v.lemma, RuleIrregularVerb)
		}
	}
	for _, dv := range derivedVerbs {
		prefix := strings.TrimSuffix(dv[0], dv[1])
		for _, f := range base[dv[1]] {
			add(prefix+f, dv[0], RuleIrregularVerb)
		}
	}
	for f, l := range irregularAdjectives {
		add(f, l, RuleIrregularAdjective)
	}
	return m
}
