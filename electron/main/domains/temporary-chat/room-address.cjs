'use strict';

const MAX_MEMBERS = 6;

// Only shortcut unambiguous, standalone invitations from the user's own text.
// Quoted messages, files and previous turns must not summon the whole room.
// Anything more complex goes to the regular semantic speaker selector.
function invitation(text) {
  if (typeof text !== 'string' || text.length > 160) return;
  const line = text.normalize('NFKC').trim().replace(/[\s!。.…~?、\p{Emoji_Presentation}\uFE0F]+$/u, '');
  if (/^(?:hi|hey|hello|good (?:morning|afternoon|evening)),?\s+(?:all|everyone|everybody|team|folks|you all)$/i.test(line)) return 'greeting';
  const message = line.replace(/\s+/gu, '');
  const hello = message.replace(/^(?:哈[啰喽罗]|嗨|hi|hello|hey),?/iu, '');
  const greeting = hello.match(/^(?:你们|大家|各位|小伙伴们|朋友们|同学们|伙伴们),?(.*)$/u);
  if (greeting && ((!greeting[1] && hello !== message)
    || /^(?:好|早|早安|早上好|上午好|中午好|下午好|晚上好|好久不见|都在吗|在吗)[啊呀哇啦哈嘛呢吗喔哦]*$/u.test(greeting[1]))) return 'greeting';

  const command = message.replace(/^(?:请|麻烦|让)/u, '').replace(/[啊呀吧哈啦]+$/u, '');
  const audience = command.match(/^(你们|大家|各位|我们|所有人|全体成员|全员|房间成员|每个人|每人|每位成员|每位)((?:都|各自|各|分别|依次|轮流|一起|来|先|每人)*)(.*)$/u);
  const action = audience ? audience[3].replace(/^用一句话/u, '') : command;
  if (/^(?:互相|相互)(?:认识|介绍)(?:一下|下)?(?:自己)?(?:,?了解(?:一下|下)?(?:各自|彼此|互相|你们)?的?(?:职责|分工|工作|角色))?$/u.test(action)) return 'introductions';
  if (/^(?:互相|相互)(?:打(?:个|声)?招呼|问(?:个)?好)$/u.test(action)) return 'peerGreeting';
  if (!audience) return;
  if (/^(?:打(?:个|声)?招呼|问(?:个)?好)$/u.test(action)) return 'greeting';
  if (/^(?:做(?:个|一下)?自我介绍|自我介绍(?:一下|下)?|介绍(?:一下|下)?(?:自己|各自的职责))$/u.test(action)) return 'introductions';
  const each = /^(?:每|全|所有人)/u.test(audience[1]) || /都|各|分别|依次|轮流|每人/u.test(audience[2]);
  if (each && /^(?:说说看?|说一下|说一句(?:话)?|说两句|聊聊|发言|回答(?:一下)?|回复(?:一下)?|发表(?:一下)?(?:意见|看法)|谈谈(?:自己的)?(?:看法|想法))$/u.test(action)) return 'everyone';
}

// Only the two people the user has already invited have a guaranteed turn.
// Named casting, quoted examples and mixed requests need the regular selector.
function invitesDuet(text, members) {
  if (members?.length !== 2 || typeof text !== 'string' || text.length > 160) return false;
  const line = text.normalize('NFKC').replace(/[ \t]/gu, '');
  if (!/^(?:换个话题,?)?(?:请|麻烦)?(?:你俩|你们俩|你们两个|二位|两位)[,、]?/u.test(line) ||
      /[\n@<>`“”「」『』"‘’]|不要|不用|无需|别|禁止|只有|只让|只要|仅|独自|分工|任务|执行|提交|修改|然后再/u.test(line) ||
      members.some(member => line.toLowerCase().includes(member.name.toLowerCase()))) return false;
  return /即兴|演一下|演个|扮演|对戏|接龙|接梗|说相声/u.test(line) &&
    /(?:先(?:开口|说|来|讲|起).{0,36}接(?:一句|着说|上)|(?:一人|每人|各说|轮流各)一句)话?(?:就好|就行|吧|啊)?[。.!~]*$/u.test(line);
}

// Even a confident selector shouldn't summon the whole room on the basis
// of a greeting embedded in a narrower question.
function allowEveryone(text) {
  if (typeof text !== 'string') return false;
  const line = text.normalize('NFKC');
  if (/@|\b(?:only|just|except|alone|not)\b/iu.test(line)) return false;
  const message = line.replace(/\s+/gu, '');
  if (/(?:不要|不用|不必|无需|禁止|别让|除外|其他人|其余|派代表|选一|只[有要需让请由限选派用想找听]|仅[需让请由限])/u.test(message)) return false;
  if (/[一1](?:个人|人|位|个)(?:即可|就好|就行|回答|回复|发言|来说|来答)/u.test(message)) return false;
  return /(?:大家|各位|你们|每[位个人]|所有|全[员体部组]|分别|各自|轮流|依次|互相|相互)/u.test(message)
    || /\b(?:everyone|everybody|all|each|folks|team)\b/iu.test(line);
}

// A direct invitation to collaborate gives everyone a chance to volunteer,
// not an obligation to speak. Leave ambiguous wording and ordered replies
// to the selector. A restriction on tools does not limit the addressees.
function invitesCollaboration(text) {
  if (typeof text !== 'string') return false;
  const message = text.normalize('NFKC').trim().replace(/\s+/gu, '');
  if (!/^(?:请|麻烦|辛苦)?(?:你们|大家|各位|全组|全员)[,、]?(?:请|来|都|先)?(?:一起|共同|合作|协作|分工|配合)/u.test(message)) return false;
  if (/(?:依次|轮流|按顺序|先由|先让|先请|先.{1,24}再|一个答案|一人回复|一个人答)/u.test(message)) return false;
  return allowEveryone(text.replace(/(?:不要|不用|无需|禁止)(?:调用|使用)?工具/gu, ''));
}

module.exports = { MAX_MEMBERS, invitation, invitesDuet, allowEveryone, invitesCollaboration };
