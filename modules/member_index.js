// ICU's pinyin collation groups Han characters without shipping a third-party
// pinyin dictionary. Polyphonic initials follow the browser's default reading.
const pinyin=new Intl.Collator("zh-CN-u-co-pinyin",{sensitivity:"base"});
const letters="ABCDEFGHJKLMNOPQRSTWXYZ";
const boundaries=[..."阿八嚓哒妸发旮哈讥喀垃妈拏噢妑七呥仨他哇夕丫匝"];
export const indexLetters=[..."ABCDEFGHIJKLMNOPQRSTUVWXYZ","#"];
export function memberInitial(name){
  const chars=[...String(name||"").trim().normalize("NFKC")];
  const first=chars.find(c=>/[A-Za-z\p{Script=Han}]/u.test(c));
  if(!first)return "#";
  if(/^[A-Za-z]$/.test(first))return first.toUpperCase();
  let result="A";
  for(let i=0;i<boundaries.length;i++)if(pinyin.compare(first,boundaries[i])>=0)result=letters[i];
  return result;
}
export function sortMembers(items){
  return [...items].sort((a,b)=>indexLetters.indexOf(memberInitial(a.display_name))-indexLetters.indexOf(memberInitial(b.display_name))
    ||pinyin.compare(a.display_name||"",b.display_name||"")||String(a.member_id).localeCompare(String(b.member_id)));
}
export function allowsIndexKey(event){
  const target=event.target;
  return !event.ctrlKey&&!event.metaKey&&!event.altKey&&!event.isComposing&&!event.repeat
    && /^[a-z]$/i.test(event.key||"")
    && !target?.closest?.("input,textarea,select,[contenteditable]:not([contenteditable=false]),.modal-bg,.ar-overlay");
}
