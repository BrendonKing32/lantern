// Shared by the Echoes lens and Habits, so both pass over the same words.

/** Words too common to hear twice. Short words aren't here for being short: *eye* and *sky* are worth catching. */
const COMMON = new Set(
  `a an the this that these those such same other others another each every either neither both all any some none no
  not many much more most few less least several enough
  i me my mine myself you your yours yourself yourselves he him his himself she her hers herself it its itself
  we us our ours ourselves they them their theirs themselves one ones oneself em
  who whom whose which what whatever whoever someone somebody something anyone anybody anything
  everyone everybody everything nobody nothing
  about above across after against along alongside amid among around as at before behind below beneath beside
  besides between beyond by despite down during except for from in inside into near of off on onto out outside over
  past per round since through throughout till to toward towards under underneath until up upon with within without
  and but or nor so yet if because although though unless while whereas whether than when whenever where wherever
  how why
  am is are was were be been being do does did doing done have has had having can could may might must shall
  should will would ought cannot
  zero two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen
  eighteen nineteen twenty thirty forty fifty sixty seventy eighty ninety hundred hundreds thousand thousands million
  millions dozen first once twice
  said say says saying ask asks asked asking
  just back like then there here now again still even only also too very quite rather almost already always never
  ever often sometimes perhaps maybe really away else instead soon later well next last own yes okay ok oh
  go goes going gone went come comes came coming get gets got getting gotten let lets o'clock y'all`.split(/\s+/),
);

/** Contractions, by their endings. A possessive 's isn't one: it's taken off. */
const CONTRACTION = /(?:n't|'d|'ll|'re|'ve|'m)$/;

/** Whether a lowercased word, with straight apostrophes, is too common to remark on. So are numbers and contractions. */
export const isCommon = (plain: string): boolean =>
  /^\p{N}/u.test(plain) || COMMON.has(plain.replace(/'s$/, "")) || COMMON.has(plain) || CONTRACTION.test(plain);
