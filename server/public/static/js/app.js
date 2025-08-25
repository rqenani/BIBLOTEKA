/* ======================  KONFIG  ====================== */
const API_BASE = window.__API_BASE || ''; // p.sh. '' kur është i njëjti origin
const PLACEHOLDER = 'https://placehold.co/400x600/e2e8f0/a0aec0?text=Imazhi+Mungon';

/* ======================  GJENDJE  ====================== */
let combinedData = [];    // kartat në grid (nga inventari aktiv)
let currentBookData = {}; // libri i zgjedhur për modal
let liveEvents = [];      // njoftime për ticker

/* ======================  UTIL  ====================== */
const qs  = (s,root=document)=>root.querySelector(s);
const fmt = (n)=> new Intl.NumberFormat('sq-AL').format(n||0);
const one = (x)=>x && x[0] ? x[0] : '';

/* ======================  NGARKIMI FILLIMTAR  ====================== */
main().catch(console.error);

async function main(){
  setupEventListeners();
  mountAds();             // vendos blloqet e AdSense në DOM
  await Promise.all([loadInventory(), hydrateTicker()]);
  hookSSE();
}

/* ======================  INVENTAR & LISTING-ET  ====================== */
async function loadInventory(){
  try{
    const r = await fetch(`${API_BASE}/api/inventory`);
    const inv = await r.json(); // pritet: [{id,book_id,title,author,cover_url,quantity,price,owner_*}, ...]
    combinedData = inv.map(row => ({
      id: row.id,
      bookKey: String(row.book_id),
      listingType: 'sell',
      price: row.price || 0,
      condition: row.condition || 'good',
      sellerName: row.owner_name || '',
      sellerPhone: row.owner_phone || '',
      sellerEmail: row.owner_email || '',
      book: {
        key: `/works/${row.book_id}`,
        title: row.title || 'Pa titull',
        author: row.author || 'I panjohur',
        coverUrl: row.cover_url || PLACEHOLDER
      }
    }));
    applyLocalFilters();
    updateBreakingNewsFromEvents(combinedData.slice(0,10).map(x => ({
      message: `${x.sellerName||'Një përdorues'} sapo shiti librin "${x.book.title}"!`
    })));
    refreshAds();
  }catch(e){ console.error('loadInventory', e); }
}

/* ======================  KËRKIM I KOMBINUAR  ====================== */
async function handleMainSearch(){
  const query = qs('#searchInput').value.trim();
  const grid = qs('#resultsGrid');
  const noResults = qs('#noResults');

  if(!query){ applyLocalFilters(); return; }
  grid.innerHTML = loaderHTML('Duke kërkuar…');
  noResults.classList.add('hidden'); grid.classList.remove('hidden');

  try{
    const [localBooks, googleBooks, openBooks] = await Promise.all([
      fetchJSON(`${API_BASE}/api/books?search=${encodeURIComponent(query)}&withInventory=1`),
      fetchGoogleBooks(query),
      fetchOpenLibrary(query)
    ]);

    const normLocal = localBooks.map(x => ({
      source:'local',
      key: `/works/${x.id}`,
      localId: x.id,
      title: x.title,
      author: x.author,
      coverUrl: x.cover_url || PLACEHOLDER,
      isbn: x.isbn || null,
      hasLocal: (x.inventory_total||0) > 0
    }));
    const normGoogle = googleBooks.map(v => ({
      source:'google',
      key: v.olKey || '',
      localId: null,
      title: v.title,
      author: v.author,
      coverUrl: v.cover || PLACEHOLDER,
      isbn: one(v.isbn),
      hasLocal: false
    }));
    const normOpen = openBooks.map(d => ({
      source:'openlibrary',
      key: d.key,
      localId: null,
      title: d.title,
      author: d.author,
      coverUrl: d.cover || PLACEHOLDER,
      isbn: null,
      hasLocal: false
    }));

    // Deduplikim: lokale > Google > OL
    const byK = new Map();
    const put = (b)=>{
      const k = (b.isbn && String(b.isbn).toLowerCase()) ||
                (b.title+'|'+(b.author||'')).toLowerCase().replace(/\s+/g,' ').trim();
      if (!byK.has(k)) byK.set(k, b);
      else {
        const cur = byK.get(k);
        const priority = p => p==='local'?3 : p==='google'?2 : 1;
        if (priority(b.source) > priority(cur.source)) byK.set(k, b);
      }
    };
    normLocal.forEach(put); normGoogle.forEach(put); normOpen.forEach(put);

    renderApiResults([...byK.values()]);
    refreshAds();
  }catch(e){
    console.error(e);
    grid.innerHTML = `<div class="col-span-full text-center p-8 text-red-500">Gabim gjatë kërkimit.</div>`;
  }
}

async function fetchGoogleBooks(q){
  try{
    const key = window.__gb_key ? `&key=${encodeURIComponent(window.__gb_key)}` : '';
    const r = await fetch(`https://www.googleapis.com/books/v1/volumes?printType=books&maxResults=12&q=${encodeURIComponent(q)}${key}`);
    const d = await r.json();
    const arr = (d.items||[]).map(x=>{
      const vi = x.volumeInfo||{};
      const ids = (vi.industryIdentifiers||[]).map(i=>i.identifier).filter(Boolean);
      return {
        title: vi.title || 'Pa titull',
        author: one(vi.authors||['I panjohur']),
        cover: (vi.imageLinks&& (vi.imageLinks.thumbnail||vi.imageLinks.smallThumbnail)) || null,
        isbn: ids,
        olKey: ''
      };
    });
    return arr;
  }catch{ return []; }
}

async function fetchOpenLibrary(q){
  try{
    const r = await fetch(`https://openlibrary.org/search.json?q=${encodeURIComponent(q)}&limit=12&fields=key,title,author_name,cover_i`);
    const d = await r.json();
    return (d.docs||[]).map(b=>({
      key: b.key,
      title: b.title || 'Pa titull',
      author: (b.author_name||['I panjohur'])[0],
      cover: b.cover_i ? `https://covers.openlibrary.org/b/id/${b.cover_i}-M.jpg` : null
    }));
  }catch{ return []; }
}

/* ======================  RENDERO GRID-IN  ====================== */
function renderLocalListings(list){
  const grid = qs('#resultsGrid');
  const noResults = qs('#noResults');
  grid.innerHTML='';

  if(!list.length){ noResults.classList.remove('hidden'); grid.classList.add('hidden'); return; }
  noResults.classList.add('hidden'); grid.classList.remove('hidden');

  const conditionText = { new:'Si i ri', good:'I mirëmbajtur', used:'Me shenja përdorimi' };

  list.forEach(item=>{
    const el = document.createElement('div');
    const priceHTML = item.listingType==='buy'
      ? `<p class="mt-2 font-semibold text-gray-700 text-md">Kërkohet për blerje</p>`
      : `<p class="mt-2 font-bold text-blue-600 text-xl">${fmt(item.price)} Lekë</p>`;
    const conditionHTML = (['buy','digital'].includes(item.listingType)) ? '' :
      `<p class="text-sm text-gray-600 mt-1">Gjendja: ${conditionText[item.condition]}</p>`;

    el.className = 'bg-white rounded-xl shadow-md overflow-hidden transform hover:-translate-y-1 transition duration-300 book-card relative';
    el.innerHTML = `
      <div class="absolute top-2 right-2 px-2 py-1 text-xs text-white font-bold rounded-full bg-green-500 z-10">Në Shitje</div>
      <img class="h-64 w-full object-cover" src="\${item.book.coverUrl}" onerror="this.onerror=null;this.src='${PLACEHOLDER}';">
      <div class="p-4">
        <h3 class="font-bold text-lg truncate">\${item.book.title}</h3>
        <p class="text-gray-500 text-sm truncate">\${item.book.author}</p>
        ${priceHTML}
        ${conditionHTML}
      </div>
      <div class="absolute inset-0 bg-black/70 flex items-center justify-center opacity-0 overlay cursor-pointer">
        <button class="text-white font-bold py-2 px-4 rounded border-2 border-white hover:bg-white hover:text-black transition">Shiko Detajet</button>
      </div>`;
    el.querySelector('.overlay').onclick = ()=> showBookAndListingDetails(item.book);
    grid.appendChild(el);
  });
}

function renderApiResults(books){
  const grid = qs('#resultsGrid'); grid.innerHTML='';
  books.forEach(b=>{
    const card = document.createElement('div');
    const badge = b.hasLocal ? `<div class="absolute top-2 left-2 px-2 py-1 text-xs bg-green-500 text-white rounded-full z-10">Ka Njoftime</div>`:'';
    card.className = 'bg-white rounded-xl shadow-md overflow-hidden transform hover:-translate-y-1 transition duration-300 book-card relative';
    card.innerHTML = `
      ${badge}
      <img class="h-64 w-full object-cover" src="\${b.coverUrl||'${PLACEHOLDER}'}" onerror="this.onerror=null;this.src='${PLACEHOLDER}';">
      <div class="p-4">
        <h3 class="font-bold text-lg truncate">\${b.title}</h3>
        <p class="text-gray-500 text-sm truncate">\${b.author||'I panjohur'}</p>
        <p class="text-xs text-slate-500 mt-1">\${b.source==='local'?'Lokale':'Nga '+(b.source==='google'?'Google Books':'Open Library')}</p>
      </div>
      <div class="absolute inset-0 bg-black/70 flex items-center justify-center opacity-0 overlay cursor-pointer">
        <button class="text-white font-bold py-2 px-4 rounded border-2 border-white hover:bg-white hover:text-black transition">Shiko / Listo</button>
      </div>`;
    card.querySelector('.overlay').onclick = ()=> { showBookAndListingDetails(b); };
    grid.appendChild(card);
  });
}

/* ======================  DETAJE LIBRI & KRIJIMI I LISTIMEVE  ====================== */
async function showBookAndListingDetails(book){
  const contentDiv = qs('#viewListingContent');
  contentDiv.innerHTML = `<div class="text-center p-8">${loaderSpinner()}</div>`;
  openModal('viewListingModal');

  let bookId = book.localId || (book.key||'').replace('/works/','') || null;
  if (!bookId && (book.title || book.author)){
    try{
      const br = await fetch(`${API_BASE}/api/books`, {
        method:'POST', headers:{'Content-Type':'application/json'},
        body: JSON.stringify({ title: book.title, author: book.author||'I panjohur', cover_url: book.coverUrl||PLACEHOLDER })
      });
      const bj = await br.json(); bookId = bj.id;
      book.localId = bj.id; book.key = `/works/${bj.id}`;
    }catch{}
  }

  const [desc, listings, inv] = await Promise.all([
    fetchDescription(book.key),
    bookId ? fetchJSON(`${API_BASE}/api/listings?book_id=${bookId}`) : Promise.resolve([]),
    bookId ? fetchJSON(`${API_BASE}/api/inventory?book_id=${bookId}`) : Promise.resolve([])
  ]);

  const all = [
    ...inv.map(i=>({kind:'sell', who:i.owner_name, price:i.price, quantity:i.quantity, phone:i.owner_phone, email:i.owner_email})),
    ...listings.map(l=>({kind:l.type, who:l.contact_name, price:l.price, quantity:l.quantity, phone:l.contact_phone, email:l.contact_email}))
  ];

  let listHTML = '<h4 class="font-semibold text-xl mb-3">Njoftime për këtë libër</h4>';
  if (all.length){
    listHTML += '<div class="space-y-4">';
    all.forEach(x=>{
      const isReq = x.kind==='buy';
      const head = isReq ? `Kërkohet nga ${x.who||''}` : `${x.who||''} - <span class="text-blue-600 font-bold">${fmt(x.price)} Lekë</span> ${x.quantity?`<span class="text-slate-500">• ${fmt(x.quantity)} copë</span>`:''}`;
      listHTML += `
        <div class="border p-3 rounded-lg bg-gray-50">
          <p class="font-semibold">${head}</p>
          <div class="text-sm mt-2">
            ${x.phone?`<a href="tel:${x.phone}" class="text-blue-600 hover:underline mr-4"><i class="fas fa-phone mr-1"></i> ${x.phone}</a>`:''}
            ${x.email?`<a href="mailto:${x.email}" class="text-blue-600 hover:underline"><i class="fas fa-envelope mr-1"></i> ${x.email}</a>`:''}
          </div>
        </div>`;
    });
    listHTML += '</div>';
  } else {
    listHTML += '<p class="text-gray-500">Ende nuk ka njoftime. Bëhu i pari!</p>';
  }

  contentDiv.innerHTML = `
    <div class="grid grid-cols-1 md:grid-cols-3 gap-6">
      <div class="md:col-span-1">
        <img src="${book.coverUrl||PLACEHOLDER}" class="w-full h-auto object-cover rounded-lg shadow-lg" onerror="this.onerror=null;this.src='${PLACEHOLDER}';">
      </div>
      <div class="md:col-span-2">
        <h3 class="text-3xl font-bold">${book.title||'Pa titull'}</h3>
        <p class="text-lg text-gray-500 mb-4">${book.author||'I panjohur'}</p>
        <div class="mt-4 border-t pt-4">
          <h4 class="font-semibold text-xl mb-2">Përshkrimi i Librit</h4>
          <p class="text-gray-700 max-h-48 overflow-y-auto pr-2">${await fetchDescription(book.key)}</p>
        </div>
      </div>
    </div>
    <div class="mt-6 border-t pt-4">${listHTML}</div>
    <div class="mt-6 border-t pt-4 text-center">
      <button id="listThisBookBtn" class="bg-blue-600 text-white px-6 py-3 rounded-lg font-semibold hover:bg-blue-700 transition shadow-sm">
        <i class="fas fa-plus-circle mr-2"></i>Shto Njoftimin Tënd për këtë Libër
      </button>
    </div>`;

  qs('#listThisBookBtn').onclick = ()=>{
    currentBookData = {
      id: book.localId || bookId || null,
      key: book.key || (book.localId?`/works/${book.localId}`:''),
      title: book.title,
      author: book.author,
      coverUrl: book.coverUrl||PLACEHOLDER
    };
    qs('#listingBookCover').src = currentBookData.coverUrl;
    qs('#listingBookTitle').textContent = currentBookData.title;
    qs('#listingBookAuthor').textContent = currentBookData.author;
    closeModal('viewListingModal');
    openModal('listingDetailsModal');
  };
}

async function fetchDescription(workKey){
  if (!workKey || workKey.startsWith('/works/MANUAL_')) return 'Përshkrimi nuk është i disponueshëm.';
  try{
    const r = await fetch(`https://openlibrary.org${workKey}.json`);
    if (!r.ok) return 'Përshkrimi nuk mund të ngarkohej.';
    const d = await r.json();
    let desc = 'Përshkrimi nuk është i disponueshëm.';
    if (typeof d.description === 'string') desc = d.description;
    else if (d.description && d.description.value) desc = d.description.value;
    return (desc||'').split(/[\r\n]{3,}/)[0].trim();
  }catch{ return 'Gabim në ngarkimin e përshkrimit.'; }
}

function fetchJSON(u, init){ return fetch(u, init).then(r=>r.json()); }

/* ====== PUBLIKIMI I NJOFTIMIT (shitje/qera/dixhital/kërkesë) ====== */
async function handleListingSubmit(e){
  e.preventDefault();

  // 1) Siguro librin në DB
  let bookId = currentBookData.id || null;
  if (!bookId){
    const br = await fetch(`${API_BASE}/api/books`, {
      method:'POST', headers:{'Content-Type':'application/json'},
      body: JSON.stringify({
        title: currentBookData.title,
        author: currentBookData.author,
        cover_url: currentBookData.coverUrl
      })
    });
    const b = await br.json(); bookId = b.id;
  }

  // 2) Fushat
  const type = qs('#listingType').value;
  const price = Number(qs('#listingPrice').value) || 0;
  const condition = qs('#listingCondition').value;
  const contact_name  = qs('#sellerName').value;
  const contact_phone = qs('#sellerPhone').value;
  const contact_email = qs('#sellerEmail').value;

  try{
    if (type !== 'buy'){
      await fetch(`${API_BASE}/api/inventory`, {
        method:'POST', headers:{'Content-Type':'application/json'},
        body: JSON.stringify({
          book_id: bookId,
          quantity: 1,
          price,
          condition,
          owner_name: contact_name,
          owner_phone: contact_phone,
          owner_email: contact_email
        })
      });
    }
    await fetch(`${API_BASE}/api/listings`, {
      method:'POST', headers:{'Content-Type':'application/json'},
      body: JSON.stringify({
        type, book_id: (type==='buy'? null : bookId),
        price,
        contact_name, contact_phone, contact_email
      })
    });

    closeModal('listingDetailsModal');
    e.target.reset();
    currentBookData = {};
    await loadInventory();
  }catch(err){
    console.error('handleListingSubmit', err);
    alert('S’u dërgua dot njoftimi. Shiko log-et e serverit.');
  }
}

/* ======================  FILTRA  ====================== */
function applyLocalFilters(){
  const filterType = qs('#filterSelect').value;
  const filtered = combinedData.filter(x=> filterType==='all' || x.listingType===filterType);
  renderLocalListings(filtered);
}

function renderLocalListings(list){
  const grid = qs('#resultsGrid');
  const noResults = qs('#noResults');
  grid.innerHTML='';

  if(!list.length){ noResults.classList.remove('hidden'); grid.classList.add('hidden'); return; }
  noResults.classList.add('hidden'); grid.classList.remove('hidden');

  const conditionText = { new:'Si i ri', good:'I mirëmbajtur', used:'Me shenja përdorimi' };

  list.forEach(item=>{
    const el = document.createElement('div');
    const priceHTML = item.listingType==='buy'
      ? `<p class="mt-2 font-semibold text-gray-700 text-md">Kërkohet për blerje</p>`
      : `<p class="mt-2 font-bold text-blue-600 text-xl">${fmt(item.price)} Lekë</p>`;
    const conditionHTML = (['buy','digital'].includes(item.listingType)) ? '' :
      `<p class="text-sm text-gray-600 mt-1">Gjendja: ${conditionText[item.condition]}</p>`;

    el.className = 'bg-white rounded-xl shadow-md overflow-hidden transform hover:-translate-y-1 transition duration-300 book-card relative';
    el.innerHTML = `
      <div class="absolute top-2 right-2 px-2 py-1 text-xs text-white font-bold rounded-full bg-green-500 z-10">Në Shitje</div>
      <img class="h-64 w-full object-cover" src="\${item.book.coverUrl}" onerror="this.onerror=null;this.src='${PLACEHOLDER}';">
      <div class="p-4">
        <h3 class="font-bold text-lg truncate">\${item.book.title}</h3>
        <p class="text-gray-500 text-sm truncate">\${item.book.author}</p>
        ${priceHTML}
        ${conditionHTML}
      </div>
      <div class="absolute inset-0 bg-black/70 flex items-center justify-center opacity-0 overlay cursor-pointer">
        <button class="text-white font-bold py-2 px-4 rounded border-2 border-white hover:bg-white hover:text-black transition">Shiko Detajet</button>
      </div>`;
    el.querySelector('.overlay').onclick = ()=> showBookAndListingDetails(item.book);
    grid.appendChild(el);
  });
}

/* ======================  TICKER (NJOFTIME LIVE)  ====================== */
async function hydrateTicker(){
  try{
    const r = await fetch(`${API_BASE}/api/notifications`);
    const arr = await r.json();
    liveEvents = arr || [];
    updateBreakingNewsFromEvents(liveEvents.slice(0,10));
  }catch{}
}

function hookSSE(){
  if (!window.EventSource) return;
  const es = new EventSource(`${API_BASE}/api/notifications/stream`);
  es.addEventListener('notification', ev=>{
    try{
      const data = JSON.parse(ev.data);
      liveEvents.unshift(data);
      appendTickerItem(data.message||'Lëvizje e re');
      refreshAds();
    }catch{}
  });
}

function updateBreakingNewsFromEvents(events){
  const ticker = qs('#breakingNewsTicker');
  if (!events.length){
    ticker.innerHTML = '<div class="ticker-item font-semibold px-8">Mirësevini në Bibloteka! Bëhuni i pari që postoni një njoftim…</div>';
    return;
  }
  ticker.innerHTML = events.map(e=>`
    <div class="ticker-item font-semibold px-8">
      <i class="fas fa-bullhorn text-yellow-300 mr-2"></i> ${e.message}
    </div>`).join('');
}
function appendTickerItem(text){
  const ticker = qs('#breakingNewsTicker');
  const el = document.createElement('div');
  el.className='ticker-item font-semibold px-8';
  el.innerHTML = `<i class="fas fa-bullhorn text-yellow-300 mr-2"></i> ${text}`;
  ticker.prepend(el);
}

/* ======================  ADSENSE  ====================== */
function mountAds(){
  const header = document.querySelector('header');
  if (header && !document.getElementById('ad-top')){
    const wrap = document.createElement('div');
    wrap.id='ad-top';
    wrap.className='max-w-6xl mx-auto px-4 py-3 flex justify-center';
    wrap.innerHTML = `
      <ins class="adsbygoogle" style="display:inline-block;width:728px;height:90px"
        data-ad-client="ca-pub-7646609826897119" data-ad-slot="2802675506"></ins>`;
    header.insertAdjacentElement('afterend', wrap);
  }
  const main = document.querySelector('main');
  if (main && !document.getElementById('ad-in-article')){
    const block = document.createElement('div');
    block.id='ad-in-article';
    block.className='container mx-auto px-4 sm:px-6 lg:px-8 my-4';
    block.innerHTML = `
      <ins class="adsbygoogle" style="display:block; text-align:center;"
        data-ad-layout="in-article" data-ad-format="fluid"
        data-ad-client="ca-pub-7646609826897119" data-ad-slot="3099007214"></ins>`;
    main.insertBefore(block, qs('#resultsGrid'));
  }
  if (!document.getElementById('ad-fluid')){
    const fluid = document.createElement('div');
    fluid.id='ad-fluid';
    fluid.className='container mx-auto px-4 sm:px-6 lg:px-8 my-6';
    fluid.innerHTML = `
      <ins class="adsbygoogle" style="display:block"
        data-ad-format="fluid" data-ad-layout-key="-6t+ed+2i-1n-4w"
        data-ad-client="ca-pub-7646609826897119" data-ad-slot="3924185480"></ins>`;
    main.appendChild(fluid);
  }
  if (!document.getElementById('ad-autorelaxed')){
    const auto = document.createElement('div');
    auto.id='ad-autorelaxed';
    auto.className='container mx-auto px-4 sm:px-6 lg:px-8 my-6';
    auto.innerHTML = `
      <ins class="adsbygoogle" style="display:block"
        data-ad-format="autorelaxed"
        data-ad-client="ca-pub-7646609826897119" data-ad-slot="6550348828"></ins>`;
    main.appendChild(auto);
  }
  refreshAds();
}
function refreshAds(){
  try{ (adsbygoogle=window.adsbygoogle||[]).push({}); }catch(e){}
}

/* ======================  MODAL & UI  ====================== */
function setupEventListeners(){
  qs('#addListingBtn').onclick = ()=> openModal('searchBookModal');
  qs('#closeSearchBookModal').onclick = ()=> closeModal('searchBookModal');
  qs('#closeListingDetailsModal').onclick = ()=> closeModal('listingDetailsModal');
  qs('#closeManualAddModal').onclick = ()=> closeModal('manualAddModal');
  qs('#closeViewListingModal').onclick = ()=> closeModal('viewListingModal');

  qs('#mainSearchBtn').onclick = handleMainSearch;
  qs('#searchInput').addEventListener('keypress', (e)=>{ if(e.key==='Enter') handleMainSearch(); });

  qs('#apiSearchBtn').onclick = ()=>{
    const v = qs('#apiSearchInput').value.trim();
    if(v) searchOpenLibraryInModal(v);
  };
  qs('#apiSearchInput').addEventListener('keypress', (e)=>{ if(e.key==='Enter') qs('#apiSearchBtn').click(); });

  qs('#filterSelect').onchange = applyLocalFilters;
  qs('#listingForm').onsubmit = handleListingSubmit;
  qs('#manualAddForm').onsubmit = handleManualAddSubmit;

  qs('#openManualAddBtn').onclick = ()=>{ closeModal('searchBookModal'); openModal('manualAddModal'); };

  qs('#listingType').addEventListener('change', (e)=>{
    const priceContainer = qs('#price-container');
    const conditionContainer = qs('#condition-container');
    const priceInput = qs('#listingPrice');
    const priceLabel = priceContainer.querySelector('label');
    if (e.target.value === 'buy'){
      priceLabel.textContent = 'Çmimi i Ofruar (Lekë)'; priceInput.required = false; conditionContainer.style.display = 'none';
    }else{
      priceLabel.textContent = 'Çmimi (Lekë)'; priceInput.required = true; conditionContainer.style.display = 'block';
    }
  });
}

function openModal(id){ const m = qs('#'+id); m.classList.remove('hidden'); setTimeout(()=>{ m.classList.remove('opacity-0'); m.querySelector('.modal-content').classList.remove('scale-95'); },10); }
function closeModal(id){ const m = qs('#'+id); m.classList.add('opacity-0'); m.querySelector('.modal-content').classList.add('scale-95'); setTimeout(()=> m.classList.add('hidden'), 300); }

function handleManualAddSubmit(e){
  e.preventDefault();
  currentBookData = {
    id: null,
    key: `/works/MANUAL_${Date.now()}`,
    title: qs('#manualTitle').value,
    author: qs('#manualAuthor').value,
    coverUrl: qs('#manualCoverUrl').value || PLACEHOLDER
  };
  qs('#listingBookCover').src = currentBookData.coverUrl;
  qs('#listingBookTitle').textContent = currentBookData.title;
  qs('#listingBookAuthor').textContent = currentBookData.author;
  closeModal('manualAddModal');
  openModal('listingDetailsModal');
  e.target.reset();
}

/* ======================  OPENLIBRARY NË MODAL  ====================== */
async function searchOpenLibraryInModal(q){
  const loader = qs('#apiLoader'); const resultsDiv = document.getElementById('apiSearchResults');
  loader.classList.remove('hidden'); resultsDiv.innerHTML='';
  try{
    const r = await fetch(`https://openlibrary.org/search.json?q=${encodeURIComponent(q)}&limit=10&fields=key,title,author_name,cover_i`);
    const d = await r.json();
    if ((d.docs||[]).length){
      d.docs.forEach(book=>{
        const coverUrl = book.cover_i ? `https://covers.openlibrary.org/b/id/${book.cover_i}-M.jpg` : 'https://placehold.co/48x72/e2e8f0/a0aec0?text=...';
        const el = document.createElement('div');
        el.className = 'flex items-center p-2 border rounded-lg hover:bg-gray-100 cursor-pointer';
        el.innerHTML = `
          <img src="${coverUrl}" class="w-12 h-18 object-cover rounded-md mr-4">
          <div><h4 class="font-semibold">${book.title||'Pa titull'}</h4><p class="text-sm text-gray-500">${(book.author_name||['I panjohur']).join(', ')}</p></div>`;
        el.onclick = ()=>{
          currentBookData = {
            id: null,
            key: book.key,
            title: book.title || 'Pa titull',
            author: (book.author_name||['I panjohur']).join(', '),
            coverUrl
          };
          qs('#listingBookCover').src = currentBookData.coverUrl;
          qs('#listingBookTitle').textContent = currentBookData.title;
          qs('#listingBookAuthor').textContent = currentBookData.author;
          closeModal('searchBookModal');
          openModal('listingDetailsModal');
        };
        resultsDiv.appendChild(el);
      });
    }else{
      resultsDiv.innerHTML = `<p class="text-center text-gray-500">Asgjë. Provoje manualisht.</p>`;
    }
  }catch{
    resultsDiv.innerHTML = `<p class="text-center text-red-500">Gabim gjatë kërkimit.</p>`;
  }finally{
    loader.classList.add('hidden');
  }
}

/* ======================  UI helpers  ====================== */
function loaderHTML(text){ return `<div class="col-span-full text-center p-8">${loaderSpinner()}<p class="mt-2 text-gray-500">${text||''}</p></div>`; }
function loaderSpinner(){ return `<div class="loader ease-linear rounded-full border-4 border-t-4 border-gray-200 h-12 w-12 mx-auto"></div>`; }
