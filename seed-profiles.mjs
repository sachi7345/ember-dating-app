// Fictional Indian-based sample profiles across major cities (adults 18+).
// Inclusive across all backgrounds; no religious exclusions.

export const SEED_PROFILES = [
  {
    id: 'p1',
    name: 'Aanya',
    age: 25,
    gender: 'woman',
    city: 'Bandra West, Mumbai',
    distanceKm: 4,
    job: 'UX Designer',
    intent: 'Casual fun',
    verified: true,
    online: true,
    likesYou: true,
    accent: 'linear-gradient(135deg, #ff7a59, #c9184a)',
    photos: ['assets/aanya.jpg'],
    bio: 'Carter Road sunsets, cold brew obsessed, and zero patience for dry texting. Take me somewhere with good cocktails and loud Bollywood-meets-house music.',
    interests: ['Cocktails', 'Coffee', 'Rooftops', 'Photography', 'Night Drives'],
    prompt: {
      q: 'My idea of a perfect night out',
      a: 'Drinks in Bandra, a walk by the sea face, and late-night pav bhaji at 1 AM.'
    },
    replies: [
      'Okay that instantly beat every boring "hi" in my DMs.',
      'Bold opening! Are we doing Bandra cocktails or Marine Drive first?',
      'If the pav bhaji spot is legit, I am definitely in.'
    ]
  },
  {
    id: 'p2',
    name: 'Karan',
    age: 28,
    gender: 'man',
    city: 'Lower Parel, Mumbai',
    distanceKm: 6,
    job: 'Investment Analyst',
    intent: 'Short-term dating',
    verified: true,
    online: true,
    likesYou: true,
    accent: 'linear-gradient(135deg, #3b82f6, #1d4ed8)',
    photos: ['assets/rohan.jpg'],
    bio: 'Finance by weekday, amateur chef and cricket nerd by weekend. Looking for real chemistry and someone down for spontaneous Goa trips.',
    interests: ['Cooking', 'Travel', 'Wine', 'Movies', 'Fitness'],
    prompt: {
      q: 'A green flag I love',
      a: 'Someone who actually laughs when plans go slightly off-script and rolls with it.'
    },
    replies: [
      'Haha fair point—keeping that exact energy.',
      'I make a mean butter garlic prawn pasta, just saying.',
      'What does your weekend look like right now?'
    ]
  },
  {
    id: 'p3',
    name: 'Meera',
    age: 27,
    gender: 'woman',
    city: 'Indiranagar, Bengaluru',
    distanceKm: 3,
    job: 'Product Manager',
    intent: 'Short-term dating',
    verified: true,
    online: true,
    likesYou: true,
    accent: 'linear-gradient(135deg, #a855f7, #ec4899)',
    photos: ['assets/meera.jpg'],
    bio: 'Filter kaapi mornings, craft beer evenings, and quick weekend treks to Nandi Hills. Big fan of witty banter and people who know what they want.',
    interests: ['Coffee', 'Hiking', 'Foodie', 'Comedy', 'Books'],
    prompt: {
      q: 'Let us skip straight to',
      a: 'Grabbing a craft pint on 12th Main and seeing if the vibe is real.'
    },
    replies: [
      'Skipping small talk? You already have my attention.',
      'Coffee at Third Wave first or straight to Indiranagar breweries?',
      'That actually sounds way too fun to say no to.'
    ]
  },
  {
    id: 'p4',
    name: 'Arjun',
    age: 27,
    gender: 'man',
    city: 'Koramangala, Bengaluru',
    distanceKm: 5,
    job: 'Software Engineer',
    intent: 'Casual fun',
    verified: true,
    online: true,
    likesYou: true,
    accent: 'linear-gradient(135deg, #06b6d4, #0f766e)',
    photos: ['assets/arjun.jpg'],
    bio: 'Half marathon runner, ramen hunter, and dangerously competitive at pool. Here to meet fun, open-minded people in the city.',
    interests: ['Fitness', 'Comedy', 'Foodie', 'Music', 'Gaming'],
    prompt: {
      q: 'Winner buys the second round',
      a: 'Eight-ball pool, trivia night, or bowling. Pick your arena.'
    },
    replies: [
      'Wait—are you actually good at pool or just bluffing?',
      'Stand-up comedy followed by midnight biryani is unbeatable.',
      'Love the confidence. Deal.'
    ]
  },
  {
    id: 'p5',
    name: 'Zoya',
    age: 24,
    gender: 'woman',
    city: 'Hauz Khas, Delhi',
    distanceKm: 7,
    job: 'Fashion Stylist',
    intent: 'Casual fun',
    verified: true,
    online: true,
    likesYou: true,
    accent: 'linear-gradient(135deg, #f43f5e, #fb923c)',
    photos: ['assets/zoya.jpg'],
    bio: 'Sarojini finds, film cameras, and late-night drives around India Gate. Flirt with me using your boldest hot take.',
    interests: ['Art', 'Photography', 'Music', 'Travel', 'Dancing'],
    prompt: {
      q: 'The quickest way to win me over',
      a: 'Send a song I have not heard yet—extra points if it hits at midnight.'
    },
    replies: [
      'Send me your go-to midnight drive track right now.',
      'Hot take accepted—you might actually survive a first drink.',
      'Momos and a drive past Lutyens Delhi? Say less.'
    ]
  },
  {
    id: 'p6',
    name: 'Kabir',
    age: 29,
    gender: 'man',
    city: 'GK-II, Delhi',
    distanceKm: 9,
    job: 'Chef & Supper Club Host',
    intent: 'Casual fun',
    verified: true,
    online: true,
    likesYou: true,
    accent: 'linear-gradient(135deg, #f59e0b, #b45309)',
    photos: ['assets/kabir.jpg'],
    bio: 'Hosting intimate weekend supper clubs and chasing the best cocktails in South Delhi. Always down for effortless chemistry and a great story.',
    interests: ['Cooking', 'Cocktails', 'Wine', 'Movies', 'Dancing'],
    prompt: {
      q: 'Two truths and a lie',
      a: 'I have cooked for a Bollywood actor, burnt maggi once, and hate garlic. Guess the lie.'
    },
    replies: [
      'Definitely the garlic one—nothing leaves my kitchen without it.',
      'Next supper club is Saturday if you want a seat at the table.',
      'Good cocktails and honest banter—my favorite combo.'
    ]
  },
  {
    id: 'p7',
    name: 'Riya',
    age: 26,
    gender: 'woman',
    city: 'Koregaon Park, Pune',
    distanceKm: 8,
    job: 'Physiotherapist',
    intent: 'Long-term',
    verified: true,
    online: false,
    likesYou: true,
    accent: 'linear-gradient(135deg, #10b981, #047857)',
    photos: ['assets/riya.jpg'],
    bio: 'Strong coffee, Lonavala sunrise drives, and emotionally intelligent people. Looking for a real spark that could grow into something lasting.',
    interests: ['Hiking', 'Fitness', 'Coffee', 'Books', 'Wine'],
    prompt: {
      q: 'Together we could',
      a: 'Leave at 5 AM for a monsoon drive and stop at every chai tapri on the way.'
    },
    replies: [
      'A monsoon Lonavala drive is honestly peak romance.',
      'Refreshing how direct that was—I like it.',
      'Tell me your favorite café in Koregaon Park.'
    ]
  },
  {
    id: 'p8',
    name: 'Siddharth',
    age: 26,
    gender: 'man',
    city: 'Banjara Hills, Hyderabad',
    distanceKm: 6,
    job: 'Music Producer',
    intent: 'Casual fun',
    verified: false,
    online: true,
    likesYou: true,
    accent: 'linear-gradient(135deg, #6366f1, #a855f7)',
    photos: ['assets/siddharth.svg'],
    bio: 'Midnight studio sessions, dim-lit lounges in Jubilee Hills, and spontaneous plans. Tell me something you only admit after one drink.',
    interests: ['Music', 'Cocktails', 'Night Drives', 'Art', 'Movies'],
    prompt: {
      q: 'Do not message me if',
      a: 'You hate spontaneous plans—my favorite nights start with 20 minutes notice.'
    },
    replies: [
      'Twenty minutes notice is actually my specialty.',
      'Send me one playlist link and I will judge your taste fairly.',
      'Late-night Irani chai after a lounge set?'
    ]
  },
  {
    id: 'p9',
    name: 'Ananya',
    age: 28,
    gender: 'woman',
    city: 'Jubilee Hills, Hyderabad',
    distanceKm: 10,
    job: 'Architect',
    intent: 'Still figuring it out',
    verified: true,
    online: true,
    likesYou: true,
    accent: 'linear-gradient(135deg, #ec4899, #8b5cf6)',
    photos: ['assets/ananya.svg'],
    bio: 'Boutique cafés, art galleries, and long conversations under fairy lights. Equally happy dressing up for a rooftop or staying in for biryani.',
    interests: ['Art', 'Coffee', 'Foodie', 'Travel', 'Beaches'],
    prompt: {
      q: 'A non-negotiable for me',
      a: 'Great sense of humor and knowing the best biryani spot in town.'
    },
    replies: [
      'Strong biryani opinions are a huge green flag.',
      'Tell me your favorite spot in Jubilee Hills.',
      'Sounds like we need to test that theory over coffee.'
    ]
  },
  {
    id: 'p10',
    name: 'Vikram',
    age: 30,
    gender: 'man',
    city: 'Salt Lake, Kolkata',
    distanceKm: 11,
    job: 'Documentary Photographer',
    intent: 'Long-term',
    verified: true,
    online: false,
    likesYou: true,
    accent: 'linear-gradient(135deg, #0ea5e9, #1e40af)',
    photos: ['assets/vikram.svg'],
    bio: 'Chasing light on Park Street, old vinyl records, and slow Sunday lunches. Looking for someone warm, curious, and unapologetically herself.',
    interests: ['Photography', 'Books', 'Travel', 'Music', 'Cooking'],
    prompt: {
      q: 'My Sunday morning looks like',
      a: 'Flury’s breakfast, street photography walk, and a good playlist.'
    },
    replies: [
      'Park Street on a Sunday morning hits completely differently.',
      'Would love to hear what you are reading right now.',
      'That made me smile—definitely glad we matched.'
    ]
  }
];
