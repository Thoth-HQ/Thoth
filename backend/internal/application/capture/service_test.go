package applicationcapture

import "testing"

func TestNFC(t *testing.T) {
	got := extract("cafe\u0301 CAFÉ")
	if len(got) != 1 || got[0].Lemma != "café" {
		t.Fatal(got)
	}
}
