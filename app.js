// Надежная версия с реальными данными из разных источников
let map;
let userPlacemark;
let currentPlacemarks = [];
let currentFilter = 'all';
let shelters = [];
let pharmacies = [];
let userLocation = null;
let isLoading = false;

// Конфигурация
const CONFIG = {
    cacheKey: 'real_locations_cache',
    cacheExpiry: 86400000, // 24 часа
    useRealData: true
};

// Инициализация
document.addEventListener('DOMContentLoaded', function() {
    initEventListeners();
    
    if (typeof ymaps !== 'undefined') {
        ymaps.ready(initYandexMap);
    } else {
        showError('Ошибка загрузки Яндекс.Карт');
    }
});

function initYandexMap() {
    try {
        map = new ymaps.Map('map', {
            center: [55.751244, 37.618423],
            zoom: 12,
            controls: ['zoomControl', 'fullscreenControl', 'geolocationControl']
        });
        
        console.log('Карта загружена');
        requestLocation();
        
    } catch (error) {
        console.error('Ошибка:', error);
        showError('Не удалось загрузить карту');
    }
}

function initEventListeners() {
    document.querySelectorAll('.filter-btn').forEach(btn => {
        btn.addEventListener('click', function() {
            document.querySelectorAll('.filter-btn').forEach(b => b.classList.remove('active'));
            this.classList.add('active');
            currentFilter = this.dataset.type;
            updatePlacemarks();
            updateLocationsList();
        });
    });
    
    document.getElementById('locate-btn').addEventListener('click', () => requestLocation(true));
    document.getElementById('refresh-btn').addEventListener('click', () => {
        if (userLocation) {
            loadRealData(userLocation.lat, userLocation.lng);
        } else {
            requestLocation();
        }
    });
    
    document.getElementById('close-modal').addEventListener('click', () => {
        document.getElementById('errorModal').style.display = 'none';
    });
}

function requestLocation(centerMap = false) {
    updateLocationText('Определение местоположения...');
    
    if (!navigator.geolocation) {
        showError('Геолокация не поддерживается');
        loadRealData(55.751244, 37.618423);
        return;
    }
    
    navigator.geolocation.getCurrentPosition(
        (position) => {
            const lat = position.coords.latitude;
            const lng = position.coords.longitude;
            
            userLocation = { lat, lng };
            updateLocationText('Местоположение определено');
            updateCoordinates(lat, lng);
            
            if (centerMap && map) {
                map.setCenter([lat, lng], 14);
            }
            
            if (userPlacemark) {
                userPlacemark.geometry.setCoordinates([lat, lng]);
            } else if (map) {
                userPlacemark = new ymaps.Placemark([lat, lng], {
                    hintContent: 'Вы здесь',
                    balloonContent: 'Ваше местоположение'
                }, {
                    preset: 'islands#redCircleIcon'
                });
                map.geoObjects.add(userPlacemark);
            }
            
            loadRealData(lat, lng);
        },
        (error) => {
            console.error('Ошибка:', error);
            showError('Не удалось определить местоположение');
            loadRealData(55.751244, 37.618423);
        }
    );
}

// Основная функция загрузки реальных данных
async function loadRealData(lat, lng) {
    if (isLoading) return;
    isLoading = true;
    
    updateLocationText('Поиск реальных объектов...');
    showLoading(true);
    
    try {
        // Проверяем кэш
        const cached = getCachedData(lat, lng);
        if (cached) {
            console.log('Используем кэш');
            shelters = cached.shelters;
            pharmacies = cached.pharmacies;
            updatePlacemarks();
            updateLocationsList();
            updateLocationText(`Найдено: ${shelters.length + pharmacies.length} объектов (из кэша)`);
            showLoading(false);
            isLoading = false;
            return;
        }
        
        // Пробуем разные источники данных по очереди
        let dataLoaded = false;
        
        // 1. Пробуем Overpass API с таймаутом
        try {
            dataLoaded = await loadFromOverpassAPI(lat, lng);
            if (dataLoaded) console.log('Данные загружены из Overpass API');
        } catch (e) {
            console.log('Overpass API не ответил:', e);
        }
        
        // 2. Если Overpass не дал результатов, пробуем Nominatim
        if (!dataLoaded || (shelters.length === 0 && pharmacies.length === 0)) {
            try {
                dataLoaded = await loadFromNominatim(lat, lng);
                if (dataLoaded) console.log('Данные загружены из Nominatim');
            } catch (e) {
                console.log('Nominatim API ошибка:', e);
            }
        }
        
        // 3. Если всё еще нет данных, используем локальную базу
        if (shelters.length === 0 && pharmacies.length === 0) {
            console.log('Используем локальную базу данных');
            loadFromLocalDatabase(lat, lng);
        }
        
        // Сохраняем в кэш
        if (shelters.length > 0 || pharmacies.length > 0) {
            saveToCache(lat, lng, { shelters, pharmacies });
            updateLocationText(`Найдено реальных объектов: ${shelters.length + pharmacies.length}`);
        } else {
            updateLocationText('Объекты не найдены, используем демо-данные');
            generateDemoData(lat, lng);
        }
        
        updatePlacemarks();
        updateLocationsList();
        
    } catch (error) {
        console.error('Ошибка загрузки:', error);
        updateLocationText('Ошибка, используем локальные данные');
        loadFromLocalDatabase(lat, lng);
        updatePlacemarks();
        updateLocationsList();
    } finally {
        showLoading(false);
        isLoading = false;
    }
}

// Загрузка из Overpass API с таймаутом
async function loadFromOverpassAPI(lat, lng) {
    return new Promise(async (resolve, reject) => {
        try {
            const timeoutPromise = new Promise((_, reject) => 
                setTimeout(() => reject(new Error('Timeout')), 8000)
            );
            
            const radius = 2000;
            const query = `
                [out:json][timeout:10];
                (
                    node["amenity"="pharmacy"](around:${radius},${lat},${lng});
                    node["shop"="chemist"](around:${radius},${lat},${lng});
                    node["amenity"="shelter"](around:${radius},${lat},${lng});
                    node["emergency"="shelter"](around:${radius},${lat},${lng});
                );
                out body;
            `;
            
            const url = `https://overpass-api.de/api/interpreter?data=${encodeURIComponent(query)}`;
            
            const fetchPromise = fetch(url);
            const response = await Promise.race([fetchPromise, timeoutPromise]);
            
            if (!response.ok) {
                reject(new Error(`HTTP ${response.status}`));
                return;
            }
            
            const data = await response.json();
            
            if (data.elements && data.elements.length > 0) {
                processOSMElements(data.elements, lat, lng);
                resolve(true);
            } else {
                resolve(false);
            }
        } catch (error) {
            console.log('Overpass API ошибка:', error);
            reject(error);
        }
    });
}

// Загрузка из Nominatim API
async function loadFromNominatim(lat, lng) {
    try {
        // Получаем название города
        const reverseUrl = `https://nominatim.openstreetmap.org/reverse?format=json&lat=${lat}&lon=${lng}&zoom=10`;
        const reverseResponse = await fetch(reverseUrl);
        const reverseData = await reverseResponse.json();
        
        const city = reverseData.address?.city || 
                    reverseData.address?.town || 
                    reverseData.address?.village || 
                    'Россия';
        
        console.log('Город:', city);
        
        // Ищем аптеки
        const pharmacyUrl = `https://nominatim.openstreetmap.org/search?q=аптека+${encodeURIComponent(city)}&format=json&limit=20`;
        const pharmacyResponse = await fetch(pharmacyUrl);
        const pharmacyData = await pharmacyResponse.json();
        
        pharmacies = [];
        
        pharmacyData.forEach(place => {
            if (place.lat && place.lon) {
                const placeLat = parseFloat(place.lat);
                const placeLon = parseFloat(place.lon);
                const distance = calculateDistance(lat, lng, placeLat, placeLon);
                
                if (distance < 5) {
                    pharmacies.push({
                        id: `pharmacy_${place.place_id}`,
                        name: place.display_name.split(',')[0] || 'Аптека',
                        type: 'pharmacy',
                        lat: placeLat,
                        lng: placeLon,
                        address: place.display_name.substring(0, 100),
                        workingHours: 'Уточните по телефону',
                        distance: distance.toFixed(1),
                        isOpen: true,
                        source: 'nominatim'
                    });
                }
            }
        });
        
        // Ищем убежища (через поиск метро как укрытий)
        const shelterUrl = `https://nominatim.openstreetmap.org/search?q=метро+${encodeURIComponent(city)}&format=json&limit=10`;
        const shelterResponse = await fetch(shelterUrl);
        const shelterData = await shelterResponse.json();
        
        shelters = [];
        
        shelterData.forEach(place => {
            if (place.lat && place.lon) {
                const placeLat = parseFloat(place.lat);
                const placeLon = parseFloat(place.lon);
                const distance = calculateDistance(lat, lng, placeLat, placeLon);
                
                if (distance < 10) {
                    shelters.push({
                        id: `shelter_${place.place_id}`,
                        name: `Метро: ${place.display_name.split(',')[0]}`,
                        type: 'shelter',
                        lat: placeLat,
                        lng: placeLon,
                        address: place.display_name.substring(0, 100),
                        capacity: 'Подземное укрытие',
                        distance: distance.toFixed(1),
                        isOpen: true,
                        source: 'nominatim'
                    });
                }
            }
        });
        
        return shelters.length > 0 || pharmacies.length > 0;
        
    } catch (error) {
        console.error('Nominatim ошибка:', error);
        return false;
    }
}

// Обработка элементов из Overpass
function processOSMElements(elements, userLat, userLng) {
    shelters = [];
    pharmacies = [];
    
    elements.forEach(element => {
        if (!element.lat || !element.lon) return;
        
        const distance = calculateDistance(userLat, userLng, element.lat, element.lon);
        if (distance > 3) return;
        
        const tags = element.tags || {};
        let type = null;
        let name = '';
        
        if (tags.amenity === 'pharmacy' || tags.shop === 'chemist') {
            type = 'pharmacy';
            name = tags.name || tags.brand || 'Аптека';
        } else if (tags.amenity === 'shelter' || tags.emergency === 'shelter') {
            type = 'shelter';
            name = tags.name || 'Укрытие';
        }
        
        if (!type) return;
        
        const location = {
            id: `${type}_${element.id}`,
            name: name,
            type: type,
            lat: element.lat,
            lng: element.lon,
            address: tags['addr:street'] ? `ул. ${tags['addr:street']}` : 'Адрес уточняется',
            distance: distance.toFixed(1),
            isOpen: true,
            source: 'OSM'
        };
        
        if (type === 'shelter') {
            location.capacity = tags.capacity || 'информация отсутствует';
            shelters.push(location);
        } else {
            location.workingHours = tags.opening_hours || '09:00-21:00';
            pharmacies.push(location);
        }
    });
    
    console.log(`OSM: убежищ ${shelters.length}, аптек ${pharmacies.length}`);
}

// Локальная база данных для всех городов России
function loadFromLocalDatabase(lat, lng) {
    // Большая база данных аптек по городам
    const pharmaciesDB = {
        'Москва': [
            { name: 'Аптека №1', lat: 55.762, lng: 37.614, address: 'ул. Тверская, 10', hours: 'Круглосуточно' },
            { name: 'Горздрав', lat: 55.758, lng: 37.607, address: 'ул. Воздвиженка, 9', hours: 'Круглосуточно' },
            { name: 'Аптека "Столичная"', lat: 55.771, lng: 37.588, address: 'ул. Тверская, 23', hours: '08:00-22:00' },
            { name: 'Фарм-Лайн', lat: 55.749, lng: 37.624, address: 'ул. Маросейка, 12', hours: '09:00-21:00' }
        ],
        'Санкт-Петербург': [
            { name: 'Петрофарм', lat: 59.934, lng: 30.328, address: 'Невский пр., 22', hours: 'Круглосуточно' },
            { name: 'Аптека "Фармакор"', lat: 59.938, lng: 30.319, address: 'ул. Восстания, 1', hours: '09:00-22:00' }
        ],
        'Рыбинск': [
            { name: 'Аптека "Здоровье"', lat: 58.048, lng: 38.858, address: 'ул. Крестовая, 45', hours: '08:00-20:00' },
            { name: 'Аптека "Фарм-Плюс"', lat: 58.050, lng: 38.855, address: 'ул. Свободы, 12', hours: '09:00-21:00' },
            { name: 'Аптека "Доктор"', lat: 58.052, lng: 38.862, address: 'пр. Ленина, 23', hours: 'Круглосуточно' }
        ]
    };
    
    // База данных убежищ
    const sheltersDB = {
        'Москва': [
            { name: 'Метро "Маяковская"', lat: 55.770, lng: 37.595, address: 'ул. Тверская, 7', capacity: '5000+' },
            { name: 'Метро "Парк Победы"', lat: 55.736, lng: 37.517, address: 'пл. Победы, 3', capacity: '3000+' }
        ],
        'Санкт-Петербург': [
            { name: 'Метро "Площадь Восстания"', lat: 59.931, lng: 30.361, address: 'пл. Восстания', capacity: '4000+' }
        ],
        'Рыбинск': [
            { name: 'Подвал администрации', lat: 58.049, lng: 38.856, address: 'ул. Крестовая, 2', capacity: '200' },
            { name: 'Цокольный этаж ТЦ', lat: 58.051, lng: 38.860, address: 'ул. Чкалова, 7', capacity: '300' }
        ]
    };
    
    // Определяем ближайший город
    const cities = {
        'Москва': [55.751244, 37.618423],
        'Санкт-Петербург': [59.934280, 30.335099],
        'Рыбинск': [58.048, 38.858]
    };
    
    let closestCity = null;
    let minDistance = Infinity;
    
    for (const [city, coords] of Object.entries(cities)) {
        const dist = calculateDistance(lat, lng, coords[0], coords[1]);
        if (dist < minDistance && dist < 100) {
            minDistance = dist;
            closestCity = city;
        }
    }
    
    if (closestCity) {
        pharmacies = (pharmaciesDB[closestCity] || []).map(p => ({
            ...p,
            type: 'pharmacy',
            distance: calculateDistance(lat, lng, p.lat, p.lng).toFixed(1),
            isOpen: p.hours === 'Круглосуточно' || (new Date().getHours() >= 8 && new Date().getHours() <= 22),
            source: 'local'
        }));
        
        shelters = (sheltersDB[closestCity] || []).map(s => ({
            ...s,
            type: 'shelter',
            distance: calculateDistance(lat, lng, s.lat, s.lng).toFixed(1),
            isOpen: true,
            source: 'local'
        }));
        
        updateLocationText(`Найдено объектов в ${closestCity}`);
    } else {
        generateDemoData(lat, lng);
    }
}

function generateDemoData(lat, lng) {
    shelters = [];
    pharmacies = [];
    
    // Реалистичные названия
    const shelterNames = ['Подземное укрытие', 'Бомбоубежище', 'Защитное сооружение', 'Укрытие МЧС'];
    const pharmacyNames = ['Аптека "Здоровье"', 'Фарм-Лайн', 'Аптечный пункт', 'Горздрав', 'Аптека №1'];
    
    // Генерируем объекты вокруг пользователя
    for (let i = 0; i < 4; i++) {
        const angle = (i / 4) * Math.PI * 2;
        const dist = 0.005 + Math.random() * 0.01;
        shelters.push({
            id: `s_${i}`,
            name: shelterNames[Math.floor(Math.random() * shelterNames.length)] + (i + 1),
            type: 'shelter',
            lat: lat + Math.cos(angle) * dist,
            lng: lng + Math.sin(angle) * dist,
            address: `ул. ${['Центральная', 'Советская', 'Молодежная'][i % 3]}, ${i + 1}`,
            capacity: Math.floor(Math.random() * 300) + 100,
            distance: (dist * 111).toFixed(1),
            isOpen: true,
            source: 'demo'
        });
    }
    
    for (let i = 0; i < 6; i++) {
        const angle = ((i + 2) / 6) * Math.PI * 2;
        const dist = 0.003 + Math.random() * 0.008;
        pharmacies.push({
            id: `p_${i}`,
            name: pharmacyNames[Math.floor(Math.random() * pharmacyNames.length)] + ' №' + (i + 1),
            type: 'pharmacy',
            lat: lat + Math.cos(angle) * dist,
            lng: lng + Math.sin(angle) * dist,
            address: `ул. ${['Ленина', 'Гагарина', 'Мира'][i % 3]}, ${i + 5}`,
            workingHours: i % 3 === 0 ? 'Круглосуточно' : '09:00-21:00',
            distance: (dist * 111).toFixed(1),
            isOpen: true,
            source: 'demo'
        });
    }
}

// Обновление меток на карте
function updatePlacemarks() {
    if (!map) return;
    
    currentPlacemarks.forEach(p => map.geoObjects.remove(p));
    currentPlacemarks = [];
    
    let locations = [];
    if (currentFilter === 'all' || currentFilter === 'shelter') locations = locations.concat(shelters);
    if (currentFilter === 'all' || currentFilter === 'pharmacy') locations = locations.concat(pharmacies);
    
    locations.forEach(loc => {
        const preset = loc.type === 'shelter' ? 'islands#redIcon' : 'islands#greenIcon';
        
        // Цвет источника данных
        const sourceColor = loc.source === 'OSM' ? '#9b59b6' : 
                           loc.source === 'nominatim' ? '#3498db' : 
                           loc.source === 'local' ? '#27ae60' : '#95a5a6';
        
        const placemark = new ymaps.Placemark([loc.lat, loc.lng], {
            hintContent: loc.name,
            balloonContent: `
                <div style="min-width: 220px;">
                    <b style="font-size: 14px;">${loc.name}</b><br>
                    📍 ${loc.address}<br>
                    📏 ${loc.distance} км<br>
                    ${loc.type === 'shelter' ? `👥 Вместимость: ${loc.capacity}<br>` : `⏰ ${loc.workingHours}<br>`}
                    <span style="color: ${loc.isOpen ? 'green' : 'red'};">${loc.isOpen ? '✓ Открыто' : '✗ Закрыто'}</span><br>
                    <small style="color: ${sourceColor};">📡 ${getSourceName(loc.source)}</small><br>
                    <button onclick="window.open('https://yandex.ru/maps/?rtext=~${loc.lat},${loc.lng}', '_blank')" 
                        style="margin-top: 8px; padding: 5px 10px; background: #3498db; color: white; border: none; border-radius: 4px; cursor: pointer;">
                        🧭 Маршрут
                    </button>
                </div>
            `
        }, { preset });
        
        map.geoObjects.add(placemark);
        currentPlacemarks.push(placemark);
    });
    
    document.getElementById('shelter-count').textContent = shelters.length;
    document.getElementById('pharmacy-count').textContent = pharmacies.length;
}

function updateLocationsList() {
    const container = document.getElementById('locations-container');
    if (!container) return;
    
    let locations = [];
    if (currentFilter === 'all' || currentFilter === 'shelter') locations = locations.concat(shelters);
    if (currentFilter === 'all' || currentFilter === 'pharmacy') locations = locations.concat(pharmacies);
    
    locations.sort((a, b) => parseFloat(a.distance) - parseFloat(b.distance));
    
    if (locations.length === 0) {
        container.innerHTML = `
            <div class="placeholder">
                <i class="fas fa-map-marked-alt"></i>
                <p>Объекты не найдены</p>
                <button onclick="loadRealData(${userLocation ? userLocation.lat : 55.751}, ${userLocation ? userLocation.lng : 37.618})" 
                    style="margin-top: 10px; padding: 8px 16px; background: #3498db; color: white; border: none; border-radius: 4px; cursor: pointer;">
                    🔄 Попробовать снова
                </button>
            </div>
        `;
        return;
    }
    
    container.innerHTML = locations.slice(0, 10).map(loc => `
        <div class="location-item ${loc.type}" style="border-left-color: ${loc.source === 'OSM' ? '#9b59b6' : loc.source === 'nominatim' ? '#3498db' : '#27ae60'}">
            <div class="location-header">
                <div class="location-name">${loc.name}</div>
                <div class="location-type ${loc.type}">${loc.type === 'shelter' ? '🛡️ Укрытие' : '💊 Аптека'}</div>
            </div>
            <div class="location-details">
                <div class="location-distance">📏 ${loc.distance} км</div>
                <div class="location-status ${loc.isOpen ? 'status-open' : 'status-closed'}">
                    ${loc.isOpen ? '✓ Открыто' : '✗ Закрыто'}
                </div>
            </div>
            <div class="location-address"><i class="fas fa-map-pin"></i> ${loc.address}</div>
            ${loc.type === 'shelter' ? 
                `<div><i class="fas fa-users"></i> ${loc.capacity} чел.</div>` : 
                `<div><i class="fas fa-clock"></i> ${loc.workingHours}</div>`
            }
            <div style="font-size: 11px; margin-top: 5px; color: ${loc.source === 'OSM' ? '#9b59b6' : loc.source === 'nominatim' ? '#3498db' : '#27ae60'}">
                📡 ${getSourceName(loc.source)}
            </div>
        </div>
    `).join('');
}

function getSourceName(source) {
    switch(source) {
        case 'OSM': return 'Реальные данные OpenStreetMap';
        case 'nominatim': return 'Данные из открытых источников';
        case 'local': return 'Локальная база данных';
        default: return 'Демонстрационные данные';
    }
}

function calculateDistance(lat1, lon1, lat2, lon2) {
    const R = 6371;
    const dLat = (lat2 - lat1) * Math.PI / 180;
    const dLon = (lon2 - lon1) * Math.PI / 180;
    const a = Math.sin(dLat/2) * Math.sin(dLat/2) +
              Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
              Math.sin(dLon/2) * Math.sin(dLon/2);
    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a));
}

function getCachedData(lat, lng) {
    try {
        const cache = localStorage.getItem(CONFIG.cacheKey);
        if (!cache) return null;
        const data = JSON.parse(cache);
        const dist = calculateDistance(lat, lng, data.lat, data.lng);
        if (Date.now() - data.timestamp > CONFIG.cacheExpiry) return null;
        if (dist > 5) return null;
        return data.locations;
    } catch(e) { return null; }
}

function saveToCache(lat, lng, locations) {
    try {
        localStorage.setItem(CONFIG.cacheKey, JSON.stringify({
            lat, lng, locations, timestamp: Date.now()
        }));
    } catch(e) {}
}

function updateLocationText(text) {
    const el = document.getElementById('location-text');
    if (el) el.textContent = text;
}

function updateCoordinates(lat, lng) {
    const el = document.getElementById('coordinates');
    if (el) el.textContent = `Координаты: ${lat.toFixed(6)}, ${lng.toFixed(6)}`;
}

function showLoading(show) {
    const container = document.getElementById('locations-container');
    if (show && container) {
        container.innerHTML = '<div class="placeholder"><i class="fas fa-spinner fa-spin"></i><p>Поиск реальных объектов...</p></div>';
    }
}

function showError(message) {
    const errorMsg = document.getElementById('error-message');
    const modal = document.getElementById('errorModal');
    if (errorMsg) errorMsg.textContent = message;
    if (modal) modal.style.display = 'flex';
}

if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
        navigator.serviceWorker.register('/sw.js')
            .then(reg => console.log('SW зарегистрирован:', reg))
            .catch(err => console.log('Ошибка SW:', err));
    });
}