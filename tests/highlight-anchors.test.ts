import { expect, test } from "bun:test";
import { captureTextSegment, validateTextSegment, isHighlightRecord, sameHighlightAnchor } from "../src/reader/highlightAnchors";
import { HIGHLIGHT_COLORS, HIGHLIGHT_HEX, highlightColor, nextHighlightColor } from "../src/reader/highlightColors";
test("raw UTF-16 offsets preserve repeated text, ligatures and combining sequences", async () => {
 const text="same ﬁ e\u0301 😀 same";
 const s=await captureTextSegment(2,text,text.lastIndexOf("same"),text.length);
 expect(s.exact).toBe("same");
 expect(s.start).toBe(text.lastIndexOf("same"));
 expect(await validateTextSegment(s,text+" same")).toBe(false);
 expect(await validateTextSegment(s,text)).toBe(true);
 expect(await validateTextSegment(s,"x"+text)).toBe(false);
 expect(await validateTextSegment({...s,start:0},text)).toBe(false);
 expect(await validateTextSegment({...s,exact:"wrong"},text)).toBe(false);
});
test("contract rejects incomplete, unordered, future and malformed records", async () => {
 const s=await captureTextSegment(1,"hello",0,5);
 const record={version:1,id:"one",createdAt:1,excerpt:"hello",anchor:{model:"pdf-text-offset-v1",segments:[s]}};
 expect(isHighlightRecord(record)).toBe(true);
 for(const value of [null,{}, {...record,version:2},{...record,anchor:{model:"future"}}, {...record,anchor:{model:"pdf-text-offset-v1",segments:[s,s]}}, {...record,createdAt:NaN}]) expect(isHighlightRecord(value)).toBe(false);
 expect(await validateTextSegment({...s,end:999},"hello")).toBe(false);
});

test("Foliate range CFIs may have an empty relative start", () => {
 expect(isHighlightRecord({version:1,id:"x",createdAt:0,excerpt:"text",anchor:{model:"epub-cfi-range-v1",cfiModel:"foliate-html-v1",cfi:"epubcfi(/6/2!/4/4/2[id],,/1:28)",exact:"text",digest:"a".repeat(64)}})).toBe(true);
});

test("context never serializes half of a surrogate pair", async () => {
 const text="😀"+"x".repeat(31)+"selected"+"x".repeat(31)+"😀";
 const segment=await captureTextSegment(1,text,33,41);
 expect(segment.prefix).toBe("x".repeat(31));
 expect(segment.suffix).toBe("x".repeat(31));
 expect(await validateTextSegment(segment,text)).toBe(true);
 expect(captureTextSegment(1,"😀",1,2)).rejects.toThrow();
});

test("anchor equality ignores native JSON property order", async () => {
 const segment=await captureTextSegment(1,"selected text",0,8);
 const first={model:"pdf-text-offset-v1" as const,segments:[segment]};
 const reordered=JSON.parse(JSON.stringify(first, Object.keys({model:0,segments:0,digest:0,suffix:0,prefix:0,exact:0,end:0,start:0,page:0})));
 expect(sameHighlightAnchor(first,reordered)).toBe(true);
 reordered.segments[0].start=1;expect(sameHighlightAnchor(first,reordered)).toBe(false);
});
test("a record's colour: its own, or yellow for none and for one this version does not know", () => {
 for(const color of HIGHLIGHT_COLORS)expect(highlightColor({color})).toBe(color);
 for(const color of [undefined,null,"teal","Yellow",3,{}])expect(highlightColor({color})).toBe("yellow");
 expect(HIGHLIGHT_HEX.yellow).toBe("#E5B94A");
 expect([nextHighlightColor("purple",1),nextHighlightColor("yellow",-1),nextHighlightColor("green",1)]).toEqual(["yellow","purple","blue"]);
});
