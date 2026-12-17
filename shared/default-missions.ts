export interface DefaultMissionSeed {
  readonly id: string;
  readonly text: string;
}

export const DEFAULT_MISSIONS: readonly DefaultMissionSeed[] = [
  { id: 'default-01', text: 'Pickpocket or reverse pickpocket someone' },
  { id: 'default-02', text: 'Try to start a conga line' },
  { id: 'default-03', text: 'Stop a conga line from starting' },
  { id: 'default-04', text: 'If everyone is inside, get everyone outside' },
  { id: 'default-05', text: "Ask everyone for a password they've been given" },
  { id: 'default-06', text: 'Find someone who responds to Marco Polo' },
  { id: 'default-07', text: 'Start a rumor about Nat' },
  {
    id: 'default-08',
    text: 'Be the flirt of the party and flirt with as many people as you can—eye contact, winks, and compliments count!',
  },
  {
    id: 'default-09',
    text: "Spill a drink on someone—without fucking up their costume—and tell them they've been baptized",
  },
  { id: 'default-10', text: "Recruit people for a pyramid scheme you've created" },
  {
    id: 'default-11',
    text: 'Read a book aloud like a librarian at story time and get 3 people to listen',
  },
  { id: 'default-12', text: "Guess people's zodiac sign until you get one right" },
  { id: 'default-13', text: 'Hold a fake election or raffle' },
  { id: 'default-14', text: 'Do a yoga pose' },
  { id: 'default-15', text: 'Make some art and tell someone about it' },
  { id: 'default-16', text: 'Start singing a well known song and get people to sing along' },
  { id: 'default-17', text: 'Drop something and get someone else to pick it up for you' },
  { id: 'default-18', text: 'Pretend to hear something and convince someone they hear it too' },
  {
    id: 'default-19',
    text: 'Start talking in rhymes and get someone to follow along without telling them the mission',
  },
  {
    id: 'default-20',
    text: 'Start a round of applause and get the room to go along with you',
  },
  { id: 'default-21', text: 'Get someone to help you cure your hiccups' },
  {
    id: 'default-22',
    text: 'Convince someone that something is voice activated and have them try it',
  },
  { id: 'default-23', text: 'Ask 3 people to kiss you' },
  { id: 'default-24', text: 'Convince a player to remove an article of clothing' },
  { id: 'default-25', text: 'Fall over and get someone to help you up' },
  { id: 'default-26', text: 'Get someone to show you a scar on their body' },
  { id: 'default-27', text: 'Wink and get someone to wink back' },
  { id: 'default-28', text: 'Get someone to take a sip of your drink' },
  { id: 'default-29', text: 'Turn off all the lights for at least 10 seconds' },
  { id: 'default-30', text: 'Get someone to pick you up' },
  {
    id: 'default-31',
    text: 'Convince someone to sit on your lap or give you their seat—extra points for interrupting a conversation to do it',
  },
  { id: 'default-32', text: 'Get someone to lie down on the floor with you' },
  { id: 'default-33', text: 'Get someone to start dancing' },
  {
    id: 'default-34',
    text: 'Start with something small like a button or coin and get people to trade you for something',
  },
  { id: 'default-35', text: 'Slip the word penetrate into the same conversation 3 times' },
  { id: 'default-36', text: 'Speak only through a sock puppet who introduces you as its son' },
  { id: 'default-37', text: 'Recruit people to help you find your keys' },
  { id: 'default-38', text: 'Get someone to swap outfits with you' },
  {
    id: 'default-39',
    text: 'Carry a roll of toilet paper around and give a square out every time you agree with someone',
  },
] as const;
