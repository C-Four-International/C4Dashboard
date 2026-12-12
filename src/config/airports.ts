import type { MonitoredAirport } from '@/types';

export const MONITORED_AIRPORTS: MonitoredAirport[] = [
  // Americas - Major US Hubs
  { iata: 'JFK', icao: 'KJFK', name: 'John F. Kennedy International', city: 'New York', country: 'USA', lat: 40.6413, lon: -73.7781, region: 'americas' },
  { iata: 'LAX', icao: 'KLAX', name: 'Los Angeles International', city: 'Los Angeles', country: 'USA', lat: 33.9416, lon: -118.4085, region: 'americas' },
  { iata: 'ORD', icao: 'KORD', name: "O'Hare International", city: 'Chicago', country: 'USA', lat: 41.9742, lon: -87.9073, region: 'americas' },
  { iata: 'ATL', icao: 'KATL', name: 'Hartsfield-Jackson Atlanta', city: 'Atlanta', country: 'USA', lat: 33.6407, lon: -84.4277, region: 'americas' },
  { iata: 'DFW', icao: 'KDFW', name: 'Dallas/Fort Worth International', city: 'Dallas', country: 'USA', lat: 32.8998, lon: -97.0403, region: 'americas' },
  { iata: 'DEN', icao: 'KDEN', name: 'Denver International', city: 'Denver', country: 'USA', lat: 39.8561, lon: -104.6737, region: 'americas' },
  { iata: 'SFO', icao: 'KSFO', name: 'San Francisco International', city: 'San Francisco', country: 'USA', lat: 37.6213, lon: -122.3790, region: 'americas' },
  { iata: 'SEA', icao: 'KSEA', name: 'Seattle-Tacoma International', city: 'Seattle', country: 'USA', lat: 47.4502, lon: -122.3088, region: 'americas' },
  { iata: 'MIA', icao: 'KMIA', name: 'Miami International', city: 'Miami', country: 'USA', lat: 25.7959, lon: -80.2870, region: 'americas' },
  { iata: 'BOS', icao: 'KBOS', name: 'Boston Logan International', city: 'Boston', country: 'USA', lat: 42.3656, lon: -71.0096, region: 'americas' },
  { iata: 'EWR', icao: 'KEWR', name: 'Newark Liberty International', city: 'Newark', country: 'USA', lat: 40.6895, lon: -74.1745, region: 'americas' },
  { iata: 'IAH', icao: 'KIAH', name: 'George Bush Intercontinental', city: 'Houston', country: 'USA', lat: 29.9902, lon: -95.3368, region: 'americas' },
  { iata: 'PHX', icao: 'KPHX', name: 'Phoenix Sky Harbor', city: 'Phoenix', country: 'USA', lat: 33.4373, lon: -112.0078, region: 'americas' },
  { iata: 'LAS', icao: 'KLAS', name: 'Harry Reid International', city: 'Las Vegas', country: 'USA', lat: 36.0840, lon: -115.1537, region: 'americas' },
  // Americas - Other
  { iata: 'YYZ', icao: 'CYYZ', name: 'Toronto Pearson', city: 'Toronto', country: 'Canada', lat: 43.6777, lon: -79.6248, region: 'americas' },
  { iata: 'YVR', icao: 'CYVR', name: 'Vancouver International', city: 'Vancouver', country: 'Canada', lat: 49.1947, lon: -123.1792, region: 'americas' },
  { iata: 'MEX', icao: 'MMMX', name: 'Mexico City International', city: 'Mexico City', country: 'Mexico', lat: 19.4363, lon: -99.0721, region: 'americas' },
  { iata: 'GRU', icao: 'SBGR', name: 'São Paulo–Guarulhos', city: 'São Paulo', country: 'Brazil', lat: -23.4356, lon: -46.4731, region: 'americas' },
  { iata: 'EZE', icao: 'SAEZ', name: 'Ministro Pistarini', city: 'Buenos Aires', country: 'Argentina', lat: -34.8222, lon: -58.5358, region: 'americas' },
  { iata: 'BOG', icao: 'SKBO', name: 'El Dorado International', city: 'Bogotá', country: 'Colombia', lat: 4.7016, lon: -74.1469, region: 'americas' },
  { iata: 'SCL', icao: 'SCEL', name: 'Arturo Merino Benítez', city: 'Santiago', country: 'Chile', lat: -33.3930, lon: -70.7858, region: 'americas' },
  { iata: 'LIM', icao: 'SPJC', name: 'Jorge Chávez International', city: 'Lima', country: 'Peru', lat: -12.0219, lon: -77.1143, region: 'americas' },

  // Europe - Major Hubs
  { iata: 'LHR', icao: 'EGLL', name: 'London Heathrow', city: 'London', country: 'UK', lat: 51.4700, lon: -0.4543, region: 'europe' },
  { iata: 'CDG', icao: 'LFPG', name: 'Paris Charles de Gaulle', city: 'Paris', country: 'France', lat: 49.0097, lon: 2.5479, region: 'europe' },
  { iata: 'FRA', icao: 'EDDF', name: 'Frankfurt Airport', city: 'Frankfurt', country: 'Germany', lat: 50.0379, lon: 8.5622, region: 'europe' },
  { iata: 'AMS', icao: 'EHAM', name: 'Amsterdam Schiphol', city: 'Amsterdam', country: 'Netherlands', lat: 52.3105, lon: 4.7683, region: 'europe' },
  { iata: 'MAD', icao: 'LEMD', name: 'Adolfo Suárez Madrid–Barajas', city: 'Madrid', country: 'Spain', lat: 40.4983, lon: -3.5676, region: 'europe' },
  { iata: 'FCO', icao: 'LIRF', name: 'Leonardo da Vinci–Fiumicino', city: 'Rome', country: 'Italy', lat: 41.8003, lon: 12.2389, region: 'europe' },
  { iata: 'MUC', icao: 'EDDM', name: 'Munich Airport', city: 'Munich', country: 'Germany', lat: 48.3537, lon: 11.7750, region: 'europe' },
  { iata: 'BCN', icao: 'LEBL', name: 'Barcelona–El Prat', city: 'Barcelona', country: 'Spain', lat: 41.2974, lon: 2.0833, region: 'europe' },
  { iata: 'LGW', icao: 'EGKK', name: 'London Gatwick', city: 'London', country: 'UK', lat: 51.1537, lon: -0.1821, region: 'europe' },
  { iata: 'ZRH', icao: 'LSZH', name: 'Zurich Airport', city: 'Zurich', country: 'Switzerland', lat: 47.4647, lon: 8.5492, region: 'europe' },
  { iata: 'VIE', icao: 'LOWW', name: 'Vienna International', city: 'Vienna', country: 'Austria', lat: 48.1103, lon: 16.5697, region: 'europe' },
  { iata: 'CPH', icao: 'EKCH', name: 'Copenhagen Airport', city: 'Copenhagen', country: 'Denmark', lat: 55.6180, lon: 12.6508, region: 'europe' },
  { iata: 'DUB', icao: 'EIDW', name: 'Dublin Airport', city: 'Dublin', country: 'Ireland', lat: 53.4264, lon: -6.2499, region: 'europe' },
  { iata: 'IST', icao: 'LTFM', name: 'Istanbul Airport', city: 'Istanbul', country: 'Turkey', lat: 41.2753, lon: 28.7519, region: 'europe' },
  { iata: 'SVO', icao: 'UUEE', name: 'Sheremetyevo International', city: 'Moscow', country: 'Russia', lat: 55.9736, lon: 37.4125, region: 'europe' },
  { iata: 'ARN', icao: 'ESSA', name: 'Stockholm Arlanda', city: 'Stockholm', country: 'Sweden', lat: 59.6519, lon: 17.9186, region: 'europe' },
  { iata: 'OSL', icao: 'ENGM', name: 'Oslo Gardermoen', city: 'Oslo', country: 'Norway', lat: 60.1939, lon: 11.1004, region: 'europe' },
  { iata: 'HEL', icao: 'EFHK', name: 'Helsinki-Vantaa', city: 'Helsinki', country: 'Finland', lat: 60.3172, lon: 24.9633, region: 'europe' },

  // Asia-Pacific
  { iata: 'HND', icao: 'RJTT', name: 'Tokyo Haneda', city: 'Tokyo', country: 'Japan', lat: 35.5494, lon: 139.7798, region: 'apac' },
  { iata: 'NRT', icao: 'RJAA', name: 'Narita International', city: 'Tokyo', country: 'Japan', lat: 35.7720, lon: 140.3929, region: 'apac' },
  { iata: 'PEK', icao: 'ZBAA', name: 'Beijing Capital', city: 'Beijing', country: 'China', lat: 40.0799, lon: 116.6031, region: 'apac' },
  { iata: 'PVG', icao: 'ZSPD', name: 'Shanghai Pudong', city: 'Shanghai', country: 'China', lat: 31.1443, lon: 121.8083, region: 'apac' },
  { iata: 'HKG', icao: 'VHHH', name: 'Hong Kong International', city: 'Hong Kong', country: 'China', lat: 22.3080, lon: 113.9185, region: 'apac' },
  { iata: 'SIN', icao: 'WSSS', name: 'Singapore Changi', city: 'Singapore', country: 'Singapore', lat: 1.3644, lon: 103.9915, region: 'apac' },
  { iata: 'ICN', icao: 'RKSI', name: 'Incheon International', city: 'Seoul', country: 'South Korea', lat: 37.4602, lon: 126.4407, region: 'apac' },
  { iata: 'BKK', icao: 'VTBS', name: 'Suvarnabhumi Airport', city: 'Bangkok', country: 'Thailand', lat: 13.6900, lon: 100.7501, region: 'apac' },
  { iata: 'SYD', icao: 'YSSY', name: 'Sydney Kingsford Smith', city: 'Sydney', country: 'Australia', lat: -33.9461, lon: 151.1772, region: 'apac' },
  { iata: 'MEL', icao: 'YMML', name: 'Melbourne Airport', city: 'Melbourne', country: 'Australia', lat: -37.6690, lon: 144.8410, region: 'apac' },
  { iata: 'DEL', icao: 'VIDP', name: 'Indira Gandhi International', city: 'Delhi', country: 'India', lat: 28.5562, lon: 77.1000, region: 'apac' },
  { iata: 'BOM', icao: 'VABB', name: 'Chhatrapati Shivaji Maharaj', city: 'Mumbai', country: 'India', lat: 19.0896, lon: 72.8656, region: 'apac' },
  { iata: 'KUL', icao: 'WMKK', name: 'Kuala Lumpur International', city: 'Kuala Lumpur', country: 'Malaysia', lat: 2.7456, lon: 101.7099, region: 'apac' },
  { iata: 'CGK', icao: 'WIII', name: 'Soekarno-Hatta International', city: 'Jakarta', country: 'Indonesia', lat: -6.1256, lon: 106.6558, region: 'apac' },
  { iata: 'MNL', icao: 'RPLL', name: 'Ninoy Aquino International', city: 'Manila', country: 'Philippines', lat: 14.5086, lon: 121.0197, region: 'apac' },
  { iata: 'TPE', icao: 'RCTP', name: 'Taiwan Taoyuan International', city: 'Taipei', country: 'Taiwan', lat: 25.0797, lon: 121.2342, region: 'apac' },
  { iata: 'AKL', icao: 'NZAA', name: 'Auckland Airport', city: 'Auckland', country: 'New Zealand', lat: -37.0082, lon: 174.7850, region: 'apac' },

  // Middle East & North Africa
  { iata: 'DXB', icao: 'OMDB', name: 'Dubai International', city: 'Dubai', country: 'UAE', lat: 25.2532, lon: 55.3657, region: 'mena' },
  { iata: 'DOH', icao: 'OTHH', name: 'Hamad International', city: 'Doha', country: 'Qatar', lat: 25.2731, lon: 51.6081, region: 'mena' },
  { iata: 'AUH', icao: 'OMAA', name: 'Abu Dhabi International', city: 'Abu Dhabi', country: 'UAE', lat: 24.4330, lon: 54.6511, region: 'mena' },
  { iata: 'RUH', icao: 'OERK', name: 'King Khalid International', city: 'Riyadh', country: 'Saudi Arabia', lat: 24.9576, lon: 46.6988, region: 'mena' },
  { iata: 'JED', icao: 'OEJN', name: 'King Abdulaziz International', city: 'Jeddah', country: 'Saudi Arabia', lat: 21.6796, lon: 39.1565, region: 'mena' },
  { iata: 'CAI', icao: 'HECA', name: 'Cairo International', city: 'Cairo', country: 'Egypt', lat: 30.1219, lon: 31.4056, region: 'mena' },
  { iata: 'TLV', icao: 'LLBG', name: 'Ben Gurion Airport', city: 'Tel Aviv', country: 'Israel', lat: 32.0055, lon: 34.8854, region: 'mena' },
  { iata: 'AMM', icao: 'OJAI', name: 'Queen Alia International', city: 'Amman', country: 'Jordan', lat: 31.7226, lon: 35.9932, region: 'mena' },
  { iata: 'BAH', icao: 'OBBI', name: 'Bahrain International', city: 'Manama', country: 'Bahrain', lat: 26.2708, lon: 50.6336, region: 'mena' },
  { iata: 'KWI', icao: 'OKBK', name: 'Kuwait International', city: 'Kuwait City', country: 'Kuwait', lat: 29.2266, lon: 47.9689, region: 'mena' },
  { iata: 'MCT', icao: 'OOMS', name: 'Muscat International', city: 'Muscat', country: 'Oman', lat: 23.5933, lon: 58.2844, region: 'mena' },
  { iata: 'CMN', icao: 'GMMN', name: 'Mohammed V International', city: 'Casablanca', country: 'Morocco', lat: 33.3675, lon: -7.5898, region: 'mena' },
  { iata: 'ALG', icao: 'DAAG', name: 'Houari Boumediene Airport', city: 'Algiers', country: 'Algeria', lat: 36.6910, lon: 3.2154, region: 'mena' },
  { iata: 'TUN', icao: 'DTTA', name: 'Tunis–Carthage International', city: 'Tunis', country: 'Tunisia', lat: 36.8510, lon: 10.2272, region: 'mena' },

  // Africa
  { iata: 'JNB', icao: 'FAOR', name: 'O.R. Tambo International', city: 'Johannesburg', country: 'South Africa', lat: -26.1392, lon: 28.2460, region: 'africa' },
  { iata: 'CPT', icao: 'FACT', name: 'Cape Town International', city: 'Cape Town', country: 'South Africa', lat: -33.9715, lon: 18.6021, region: 'africa' },
  { iata: 'NBO', icao: 'HKJK', name: 'Jomo Kenyatta International', city: 'Nairobi', country: 'Kenya', lat: -1.3192, lon: 36.9278, region: 'africa' },
  { iata: 'LOS', icao: 'DNMM', name: 'Murtala Muhammed International', city: 'Lagos', country: 'Nigeria', lat: 6.5774, lon: 3.3212, region: 'africa' },
  { iata: 'ADD', icao: 'HAAB', name: 'Bole International', city: 'Addis Ababa', country: 'Ethiopia', lat: 8.9779, lon: 38.7993, region: 'africa' },
  { iata: 'ACC', icao: 'DGAA', name: 'Kotoka International', city: 'Accra', country: 'Ghana', lat: 5.6052, lon: -0.1668, region: 'africa' },
  { iata: 'DAR', icao: 'HTDA', name: 'Julius Nyerere International', city: 'Dar es Salaam', country: 'Tanzania', lat: -6.8781, lon: 39.2026, region: 'africa' },
  { iata: 'MRU', icao: 'FIMP', name: 'Sir Seewoosagur Ramgoolam', city: 'Mauritius', country: 'Mauritius', lat: -20.4302, lon: 57.6836, region: 'africa' },
];

// Additional major international airports rendered at deeper zoom levels on the aviation layer
const ADDITIONAL_INTERNATIONAL_AIRPORTS: MonitoredAirport[] = [
  // Americas
  { iata: 'IAD', icao: 'KIAD', name: 'Washington Dulles International', city: 'Washington, D.C.', country: 'USA', lat: 38.9531, lon: -77.4565, region: 'americas' },
  { iata: 'DCA', icao: 'KDCA', name: 'Ronald Reagan Washington National', city: 'Washington, D.C.', country: 'USA', lat: 38.8512, lon: -77.0402, region: 'americas' },
  { iata: 'BWI', icao: 'KBWI', name: 'Baltimore/Washington International', city: 'Baltimore', country: 'USA', lat: 39.1754, lon: -76.6684, region: 'americas' },
  { iata: 'LGA', icao: 'KLGA', name: 'LaGuardia Airport', city: 'New York', country: 'USA', lat: 40.7769, lon: -73.8740, region: 'americas' },
  { iata: 'PHL', icao: 'KPHL', name: 'Philadelphia International', city: 'Philadelphia', country: 'USA', lat: 39.8729, lon: -75.2437, region: 'americas' },
  { iata: 'CLT', icao: 'KCLT', name: 'Charlotte Douglas International', city: 'Charlotte', country: 'USA', lat: 35.2140, lon: -80.9431, region: 'americas' },
  { iata: 'DTW', icao: 'KDTW', name: 'Detroit Metropolitan', city: 'Detroit', country: 'USA', lat: 42.2124, lon: -83.3534, region: 'americas' },
  { iata: 'MSP', icao: 'KMSP', name: 'Minneapolis–Saint Paul International', city: 'Minneapolis', country: 'USA', lat: 44.8848, lon: -93.2223, region: 'americas' },
  { iata: 'MCO', icao: 'KMCO', name: 'Orlando International', city: 'Orlando', country: 'USA', lat: 28.4312, lon: -81.3081, region: 'americas' },
  { iata: 'FLL', icao: 'KFLL', name: 'Fort Lauderdale–Hollywood International', city: 'Fort Lauderdale', country: 'USA', lat: 26.0726, lon: -80.1527, region: 'americas' },
  { iata: 'TPA', icao: 'KTPA', name: 'Tampa International', city: 'Tampa', country: 'USA', lat: 27.9755, lon: -82.5332, region: 'americas' },
  { iata: 'SLC', icao: 'KSLC', name: 'Salt Lake City International', city: 'Salt Lake City', country: 'USA', lat: 40.7899, lon: -111.9791, region: 'americas' },
  { iata: 'SAN', icao: 'KSAN', name: 'San Diego International', city: 'San Diego', country: 'USA', lat: 32.7336, lon: -117.1897, region: 'americas' },
  { iata: 'PDX', icao: 'KPDX', name: 'Portland International', city: 'Portland', country: 'USA', lat: 45.5898, lon: -122.5951, region: 'americas' },
  { iata: 'AUS', icao: 'KAUS', name: 'Austin–Bergstrom International', city: 'Austin', country: 'USA', lat: 30.1975, lon: -97.6664, region: 'americas' },
  { iata: 'HNL', icao: 'PHNL', name: 'Daniel K. Inouye International', city: 'Honolulu', country: 'USA', lat: 21.3187, lon: -157.9225, region: 'americas' },
  { iata: 'ANC', icao: 'PANC', name: 'Ted Stevens Anchorage International', city: 'Anchorage', country: 'USA', lat: 61.1743, lon: -149.9982, region: 'americas' },
  { iata: 'SJU', icao: 'TJSJ', name: 'Luis Muñoz Marín International', city: 'San Juan', country: 'USA', lat: 18.4394, lon: -66.0018, region: 'americas' },
  { iata: 'YUL', icao: 'CYUL', name: 'Montréal–Trudeau International', city: 'Montreal', country: 'Canada', lat: 45.4706, lon: -73.7408, region: 'americas' },
  { iata: 'YYC', icao: 'CYYC', name: 'Calgary International', city: 'Calgary', country: 'Canada', lat: 51.1215, lon: -114.0076, region: 'americas' },
  { iata: 'YOW', icao: 'CYOW', name: 'Ottawa Macdonald–Cartier International', city: 'Ottawa', country: 'Canada', lat: 45.3225, lon: -75.6692, region: 'americas' },
  { iata: 'YEG', icao: 'CYEG', name: 'Edmonton International', city: 'Edmonton', country: 'Canada', lat: 53.3097, lon: -113.5797, region: 'americas' },
  { iata: 'YHZ', icao: 'CYHZ', name: 'Halifax Stanfield International', city: 'Halifax', country: 'Canada', lat: 44.8808, lon: -63.5086, region: 'americas' },
  { iata: 'CUN', icao: 'MMUN', name: 'Cancún International', city: 'Cancún', country: 'Mexico', lat: 21.0365, lon: -86.8771, region: 'americas' },
  { iata: 'GDL', icao: 'MMGL', name: 'Guadalajara International', city: 'Guadalajara', country: 'Mexico', lat: 20.5218, lon: -103.3112, region: 'americas' },
  { iata: 'MTY', icao: 'MMMY', name: 'Monterrey International', city: 'Monterrey', country: 'Mexico', lat: 25.7785, lon: -100.1069, region: 'americas' },
  { iata: 'PTY', icao: 'MPTO', name: 'Tocumen International', city: 'Panama City', country: 'Panama', lat: 9.0714, lon: -79.3835, region: 'americas' },
  { iata: 'SJO', icao: 'MROC', name: 'Juan Santamaría International', city: 'San José', country: 'Costa Rica', lat: 9.9939, lon: -84.2088, region: 'americas' },
  { iata: 'GIG', icao: 'SBGL', name: 'Rio de Janeiro/Galeão International', city: 'Rio de Janeiro', country: 'Brazil', lat: -22.8099, lon: -43.2506, region: 'americas' },
  { iata: 'BSB', icao: 'SBBR', name: 'Brasília International', city: 'Brasília', country: 'Brazil', lat: -15.8711, lon: -47.9186, region: 'americas' },
  { iata: 'MVD', icao: 'SUMU', name: 'Carrasco International', city: 'Montevideo', country: 'Uruguay', lat: -34.8384, lon: -56.0308, region: 'americas' },
  { iata: 'UIO', icao: 'SEQM', name: 'Mariscal Sucre International', city: 'Quito', country: 'Ecuador', lat: -0.1292, lon: -78.3575, region: 'americas' },
  { iata: 'CCS', icao: 'SVMI', name: 'Simón Bolívar International', city: 'Caracas', country: 'Venezuela', lat: 10.6031, lon: -66.9906, region: 'americas' },
  { iata: 'HAV', icao: 'MUHA', name: 'José Martí International', city: 'Havana', country: 'Cuba', lat: 22.9892, lon: -82.4091, region: 'americas' },
  { iata: 'PUJ', icao: 'MDPC', name: 'Punta Cana International', city: 'Punta Cana', country: 'Dominican Republic', lat: 18.5674, lon: -68.3634, region: 'americas' },

  // Europe
  { iata: 'STN', icao: 'EGSS', name: 'London Stansted Airport', city: 'London', country: 'UK', lat: 51.8850, lon: 0.2350, region: 'europe' },
  { iata: 'MAN', icao: 'EGCC', name: 'Manchester Airport', city: 'Manchester', country: 'UK', lat: 53.3537, lon: -2.2750, region: 'europe' },
  { iata: 'EDI', icao: 'EGPH', name: 'Edinburgh Airport', city: 'Edinburgh', country: 'UK', lat: 55.9500, lon: -3.3725, region: 'europe' },
  { iata: 'BRU', icao: 'EBBR', name: 'Brussels Airport', city: 'Brussels', country: 'Belgium', lat: 50.9014, lon: 4.4844, region: 'europe' },
  { iata: 'MXP', icao: 'LIMC', name: 'Milan Malpensa Airport', city: 'Milan', country: 'Italy', lat: 45.6306, lon: 8.7281, region: 'europe' },
  { iata: 'VCE', icao: 'LIPZ', name: 'Venice Marco Polo Airport', city: 'Venice', country: 'Italy', lat: 45.5053, lon: 12.3519, region: 'europe' },
  { iata: 'LIS', icao: 'LPPT', name: 'Humberto Delgado Airport', city: 'Lisbon', country: 'Portugal', lat: 38.7813, lon: -9.1359, region: 'europe' },
  { iata: 'OPO', icao: 'LPPR', name: 'Francisco Sá Carneiro Airport', city: 'Porto', country: 'Portugal', lat: 41.2481, lon: -8.6814, region: 'europe' },
  { iata: 'ATH', icao: 'LGAV', name: 'Athens International', city: 'Athens', country: 'Greece', lat: 37.9364, lon: 23.9445, region: 'europe' },
  { iata: 'WAW', icao: 'EPWA', name: 'Warsaw Chopin Airport', city: 'Warsaw', country: 'Poland', lat: 52.1657, lon: 20.9671, region: 'europe' },
  { iata: 'KRK', icao: 'EPKK', name: 'Kraków John Paul II International', city: 'Kraków', country: 'Poland', lat: 50.0777, lon: 19.7848, region: 'europe' },
  { iata: 'PRG', icao: 'LKPR', name: 'Václav Havel Airport Prague', city: 'Prague', country: 'Czechia', lat: 50.1008, lon: 14.2600, region: 'europe' },
  { iata: 'BUD', icao: 'LHBP', name: 'Budapest Ferenc Liszt International', city: 'Budapest', country: 'Hungary', lat: 47.4369, lon: 19.2556, region: 'europe' },
  { iata: 'OTP', icao: 'LROP', name: 'Henri Coandă International', city: 'Bucharest', country: 'Romania', lat: 44.5711, lon: 26.0850, region: 'europe' },
  { iata: 'SOF', icao: 'LBSF', name: 'Sofia Airport', city: 'Sofia', country: 'Bulgaria', lat: 42.6967, lon: 23.4114, region: 'europe' },
  { iata: 'BEG', icao: 'LYBE', name: 'Belgrade Nikola Tesla Airport', city: 'Belgrade', country: 'Serbia', lat: 44.8184, lon: 20.3091, region: 'europe' },
  { iata: 'ZAG', icao: 'LDZA', name: 'Zagreb Airport', city: 'Zagreb', country: 'Croatia', lat: 45.7429, lon: 16.0688, region: 'europe' },
  { iata: 'BER', icao: 'EDDB', name: 'Berlin Brandenburg Airport', city: 'Berlin', country: 'Germany', lat: 52.3667, lon: 13.5033, region: 'europe' },
  { iata: 'DUS', icao: 'EDDL', name: 'Düsseldorf Airport', city: 'Düsseldorf', country: 'Germany', lat: 51.2895, lon: 6.7668, region: 'europe' },
  { iata: 'HAM', icao: 'EDDH', name: 'Hamburg Airport', city: 'Hamburg', country: 'Germany', lat: 53.6304, lon: 9.9882, region: 'europe' },
  { iata: 'GVA', icao: 'LSGG', name: 'Geneva Airport', city: 'Geneva', country: 'Switzerland', lat: 46.2381, lon: 6.1089, region: 'europe' },
  { iata: 'NCE', icao: 'LFMN', name: 'Nice Côte d’Azur Airport', city: 'Nice', country: 'France', lat: 43.6584, lon: 7.2159, region: 'europe' },
  { iata: 'ORY', icao: 'LFPO', name: 'Paris Orly Airport', city: 'Paris', country: 'France', lat: 48.7262, lon: 2.3652, region: 'europe' },
  { iata: 'KEF', icao: 'BIKF', name: 'Keflavík International', city: 'Reykjavik', country: 'Iceland', lat: 63.9850, lon: -22.6056, region: 'europe' },
  { iata: 'TLL', icao: 'EETN', name: 'Tallinn Airport', city: 'Tallinn', country: 'Estonia', lat: 59.4133, lon: 24.8328, region: 'europe' },
  { iata: 'RIX', icao: 'EVRA', name: 'Riga International', city: 'Riga', country: 'Latvia', lat: 56.9236, lon: 23.9711, region: 'europe' },
  { iata: 'VNO', icao: 'EYVI', name: 'Vilnius Airport', city: 'Vilnius', country: 'Lithuania', lat: 54.6341, lon: 25.2858, region: 'europe' },
  { iata: 'LED', icao: 'ULLI', name: 'Pulkovo Airport', city: 'Saint Petersburg', country: 'Russia', lat: 59.8003, lon: 30.2625, region: 'europe' },
  { iata: 'DME', icao: 'UUDD', name: 'Moscow Domodedovo Airport', city: 'Moscow', country: 'Russia', lat: 55.4088, lon: 37.9063, region: 'europe' },
  { iata: 'VKO', icao: 'UUWW', name: 'Vnukovo International', city: 'Moscow', country: 'Russia', lat: 55.5915, lon: 37.2615, region: 'europe' },
  { iata: 'KBP', icao: 'UKBB', name: 'Boryspil International', city: 'Kyiv', country: 'Ukraine', lat: 50.3450, lon: 30.8947, region: 'europe' },
  { iata: 'SAW', icao: 'LTFJ', name: 'Sabiha Gökçen International', city: 'Istanbul', country: 'Turkey', lat: 40.8986, lon: 29.3092, region: 'europe' },
  { iata: 'ESB', icao: 'LTAC', name: 'Ankara Esenboğa Airport', city: 'Ankara', country: 'Turkey', lat: 40.1281, lon: 32.9951, region: 'europe' },
  { iata: 'AYT', icao: 'LTAI', name: 'Antalya Airport', city: 'Antalya', country: 'Turkey', lat: 36.8987, lon: 30.8005, region: 'europe' },
  { iata: 'LCA', icao: 'LCLK', name: 'Larnaca International', city: 'Larnaca', country: 'Cyprus', lat: 34.8751, lon: 33.6249, region: 'europe' },
  { iata: 'MLA', icao: 'LMML', name: 'Malta International', city: 'Luqa', country: 'Malta', lat: 35.8575, lon: 14.4775, region: 'europe' },
  { iata: 'TBS', icao: 'UGTB', name: 'Tbilisi International', city: 'Tbilisi', country: 'Georgia', lat: 41.6692, lon: 44.9547, region: 'europe' },
  { iata: 'GYD', icao: 'UBBB', name: 'Heydar Aliyev International', city: 'Baku', country: 'Azerbaijan', lat: 40.4675, lon: 50.0467, region: 'europe' },
  { iata: 'EVN', icao: 'UDYZ', name: 'Zvartnots International', city: 'Yerevan', country: 'Armenia', lat: 40.1473, lon: 44.3959, region: 'europe' },

  // Middle East & North Africa
  { iata: 'IKA', icao: 'OIIE', name: 'Imam Khomeini International', city: 'Tehran', country: 'Iran', lat: 35.4161, lon: 51.1522, region: 'mena' },
  { iata: 'MHD', icao: 'OIMM', name: 'Mashhad International', city: 'Mashhad', country: 'Iran', lat: 36.2352, lon: 59.6410, region: 'mena' },
  { iata: 'SYZ', icao: 'OISS', name: 'Shiraz International', city: 'Shiraz', country: 'Iran', lat: 29.5392, lon: 52.5898, region: 'mena' },
  { iata: 'BGW', icao: 'ORBI', name: 'Baghdad International', city: 'Baghdad', country: 'Iraq', lat: 33.2625, lon: 44.2346, region: 'mena' },
  { iata: 'EBL', icao: 'ORER', name: 'Erbil International', city: 'Erbil', country: 'Iraq', lat: 36.2376, lon: 43.9632, region: 'mena' },
  { iata: 'BEY', icao: 'OLBA', name: 'Beirut–Rafic Hariri International', city: 'Beirut', country: 'Lebanon', lat: 33.8209, lon: 35.4884, region: 'mena' },
  { iata: 'DAM', icao: 'OSDI', name: 'Damascus International', city: 'Damascus', country: 'Syria', lat: 33.4115, lon: 36.5156, region: 'mena' },
  { iata: 'SHJ', icao: 'OMSJ', name: 'Sharjah International', city: 'Sharjah', country: 'UAE', lat: 25.3286, lon: 55.5172, region: 'mena' },
  { iata: 'DMM', icao: 'OEDF', name: 'King Fahd International', city: 'Dammam', country: 'Saudi Arabia', lat: 26.4712, lon: 49.7979, region: 'mena' },
  { iata: 'MED', icao: 'OEMA', name: 'Prince Mohammad bin Abdulaziz International', city: 'Medina', country: 'Saudi Arabia', lat: 24.5534, lon: 39.7051, region: 'mena' },
  { iata: 'SAH', icao: 'OYSN', name: 'Sanaa International', city: 'Sanaa', country: 'Yemen', lat: 15.4763, lon: 44.2197, region: 'mena' },
  { iata: 'ADE', icao: 'OYAA', name: 'Aden International', city: 'Aden', country: 'Yemen', lat: 12.8295, lon: 45.0288, region: 'mena' },
  { iata: 'HRG', icao: 'HEGN', name: 'Hurghada International', city: 'Hurghada', country: 'Egypt', lat: 27.1783, lon: 33.7994, region: 'mena' },
  { iata: 'SSH', icao: 'HESH', name: 'Sharm El Sheikh International', city: 'Sharm El Sheikh', country: 'Egypt', lat: 27.9773, lon: 34.3950, region: 'mena' },
  { iata: 'RAK', icao: 'GMMX', name: 'Marrakesh Menara Airport', city: 'Marrakesh', country: 'Morocco', lat: 31.6069, lon: -8.0363, region: 'mena' },

  // Asia-Pacific
  { iata: 'KIX', icao: 'RJBB', name: 'Kansai International', city: 'Osaka', country: 'Japan', lat: 34.4273, lon: 135.2441, region: 'apac' },
  { iata: 'FUK', icao: 'RJFF', name: 'Fukuoka Airport', city: 'Fukuoka', country: 'Japan', lat: 33.5859, lon: 130.4507, region: 'apac' },
  { iata: 'CTS', icao: 'RJCC', name: 'New Chitose Airport', city: 'Sapporo', country: 'Japan', lat: 42.7752, lon: 141.6923, region: 'apac' },
  { iata: 'OKA', icao: 'ROAH', name: 'Naha Airport', city: 'Okinawa', country: 'Japan', lat: 26.1958, lon: 127.6459, region: 'apac' },
  { iata: 'PUS', icao: 'RKPK', name: 'Gimhae International', city: 'Busan', country: 'South Korea', lat: 35.1796, lon: 128.9382, region: 'apac' },
  { iata: 'FNJ', icao: 'ZKPY', name: 'Pyongyang International', city: 'Pyongyang', country: 'North Korea', lat: 39.2241, lon: 125.6701, region: 'apac' },
  { iata: 'CAN', icao: 'ZGGG', name: 'Guangzhou Baiyun International', city: 'Guangzhou', country: 'China', lat: 23.3924, lon: 113.2988, region: 'apac' },
  { iata: 'SZX', icao: 'ZGSZ', name: 'Shenzhen Bao’an International', city: 'Shenzhen', country: 'China', lat: 22.6393, lon: 113.8107, region: 'apac' },
  { iata: 'CTU', icao: 'ZUUU', name: 'Chengdu Shuangliu International', city: 'Chengdu', country: 'China', lat: 30.5785, lon: 103.9471, region: 'apac' },
  { iata: 'CKG', icao: 'ZUCK', name: 'Chongqing Jiangbei International', city: 'Chongqing', country: 'China', lat: 29.7192, lon: 106.6417, region: 'apac' },
  { iata: 'XIY', icao: 'ZLXY', name: 'Xi’an Xianyang International', city: 'Xi’an', country: 'China', lat: 34.4471, lon: 108.7516, region: 'apac' },
  { iata: 'KHH', icao: 'RCKH', name: 'Kaohsiung International', city: 'Kaohsiung', country: 'Taiwan', lat: 22.5771, lon: 120.3500, region: 'apac' },
  { iata: 'SGN', icao: 'VVTS', name: 'Tan Son Nhat International', city: 'Ho Chi Minh City', country: 'Vietnam', lat: 10.8188, lon: 106.6519, region: 'apac' },
  { iata: 'HAN', icao: 'VVNB', name: 'Noi Bai International', city: 'Hanoi', country: 'Vietnam', lat: 21.2212, lon: 105.8072, region: 'apac' },
  { iata: 'HKT', icao: 'VTSP', name: 'Phuket International', city: 'Phuket', country: 'Thailand', lat: 8.1132, lon: 98.3169, region: 'apac' },
  { iata: 'DPS', icao: 'WADD', name: 'Ngurah Rai International', city: 'Bali', country: 'Indonesia', lat: -8.7482, lon: 115.1672, region: 'apac' },
  { iata: 'CEB', icao: 'RPVM', name: 'Mactan–Cebu International', city: 'Cebu', country: 'Philippines', lat: 10.3075, lon: 123.9794, region: 'apac' },
  { iata: 'BNE', icao: 'YBBN', name: 'Brisbane Airport', city: 'Brisbane', country: 'Australia', lat: -27.3842, lon: 153.1175, region: 'apac' },
  { iata: 'PER', icao: 'YPPH', name: 'Perth Airport', city: 'Perth', country: 'Australia', lat: -31.9403, lon: 115.9669, region: 'apac' },
  { iata: 'CHC', icao: 'NZCH', name: 'Christchurch International', city: 'Christchurch', country: 'New Zealand', lat: -43.4894, lon: 172.5322, region: 'apac' },
  { iata: 'BLR', icao: 'VOBL', name: 'Kempegowda International', city: 'Bengaluru', country: 'India', lat: 13.1986, lon: 77.7066, region: 'apac' },
  { iata: 'MAA', icao: 'VOMM', name: 'Chennai International', city: 'Chennai', country: 'India', lat: 12.9941, lon: 80.1709, region: 'apac' },
  { iata: 'HYD', icao: 'VOHS', name: 'Rajiv Gandhi International', city: 'Hyderabad', country: 'India', lat: 17.2403, lon: 78.4294, region: 'apac' },
  { iata: 'CCU', icao: 'VECC', name: 'Netaji Subhas Chandra Bose International', city: 'Kolkata', country: 'India', lat: 22.6547, lon: 88.4467, region: 'apac' },
  { iata: 'KHI', icao: 'OPKC', name: 'Jinnah International', city: 'Karachi', country: 'Pakistan', lat: 24.9065, lon: 67.1608, region: 'apac' },
  { iata: 'ISB', icao: 'OPIS', name: 'Islamabad International', city: 'Islamabad', country: 'Pakistan', lat: 33.5607, lon: 72.8516, region: 'apac' },
  { iata: 'DAC', icao: 'VGHS', name: 'Hazrat Shahjalal International', city: 'Dhaka', country: 'Bangladesh', lat: 23.8433, lon: 90.3978, region: 'apac' },
  { iata: 'CMB', icao: 'VCBI', name: 'Bandaranaike International', city: 'Colombo', country: 'Sri Lanka', lat: 7.1808, lon: 79.8841, region: 'apac' },
  { iata: 'KTM', icao: 'VNKT', name: 'Tribhuvan International', city: 'Kathmandu', country: 'Nepal', lat: 27.6966, lon: 85.3591, region: 'apac' },
  { iata: 'ALA', icao: 'UAAA', name: 'Almaty International', city: 'Almaty', country: 'Kazakhstan', lat: 43.3521, lon: 77.0405, region: 'apac' },
  { iata: 'TAS', icao: 'UTTT', name: 'Tashkent International', city: 'Tashkent', country: 'Uzbekistan', lat: 41.2579, lon: 69.2812, region: 'apac' },
  { iata: 'GUM', icao: 'PGUM', name: 'Antonio B. Won Pat International', city: 'Hagåtña', country: 'Guam', lat: 13.4834, lon: 144.7960, region: 'apac' },

  // Africa
  { iata: 'DUR', icao: 'FALE', name: 'King Shaka International', city: 'Durban', country: 'South Africa', lat: -29.6144, lon: 31.1197, region: 'africa' },
  { iata: 'DKR', icao: 'GOBD', name: 'Blaise Diagne International', city: 'Dakar', country: 'Senegal', lat: 14.6700, lon: -17.0733, region: 'africa' },
  { iata: 'ABJ', icao: 'DIAP', name: 'Félix-Houphouët-Boigny International', city: 'Abidjan', country: 'Côte d’Ivoire', lat: 5.2614, lon: -3.9263, region: 'africa' },
  { iata: 'EBB', icao: 'HUEN', name: 'Entebbe International', city: 'Entebbe', country: 'Uganda', lat: 0.0424, lon: 32.4435, region: 'africa' },
  { iata: 'KGL', icao: 'HRYR', name: 'Kigali International', city: 'Kigali', country: 'Rwanda', lat: -1.9686, lon: 30.1395, region: 'africa' },
  { iata: 'LAD', icao: 'FNLU', name: 'Quatro de Fevereiro International', city: 'Luanda', country: 'Angola', lat: -8.8584, lon: 13.2312, region: 'africa' },
  { iata: 'LUN', icao: 'FLKK', name: 'Kenneth Kaunda International', city: 'Lusaka', country: 'Zambia', lat: -15.3308, lon: 28.4526, region: 'africa' },
  { iata: 'KRT', icao: 'HSSS', name: 'Khartoum International', city: 'Khartoum', country: 'Sudan', lat: 15.5895, lon: 32.5532, region: 'africa' },
  { iata: 'FIH', icao: 'FZAA', name: 'N’Djili International', city: 'Kinshasa', country: 'DR Congo', lat: -4.3858, lon: 15.4446, region: 'africa' },
];

// Full deduplicated list of bundled major international airports (used as instant fallback while full catalog loads)
export const INTERNATIONAL_AIRPORTS: MonitoredAirport[] = (() => {
  const seen = new Set<string>();
  const merged: MonitoredAirport[] = [];
  for (const ap of [...MONITORED_AIRPORTS, ...ADDITIONAL_INTERNATIONAL_AIRPORTS]) {
    if (seen.has(ap.iata)) continue;
    seen.add(ap.iata);
    merged.push(ap);
  }
  return merged;
})();

export interface InternationalAirportRecord extends MonitoredAirport {
  tier: 1 | 2; // 1 = large international hub, 2 = medium international / scheduled commercial airport
}

export const AIRPORT_MARKER_MIN_ZOOM = 4.5;
export const AIRPORT_LABEL_MIN_ZOOM = 6.0;
export const AIRPORT_SECONDARY_MIN_ZOOM = 6.5;

const REGION_CODE_MAP: Record<string, MonitoredAirport['region']> = {
  a: 'americas',
  e: 'europe',
  p: 'apac',
  m: 'mena',
  f: 'africa',
};

let loadedAirportsCatalog: InternationalAirportRecord[] = INTERNATIONAL_AIRPORTS.map((ap) => ({
  ...ap,
  tier: 1,
}));
let fullCatalogLoaded = false;
let catalogLoadPromise: Promise<InternationalAirportRecord[]> | null = null;

export function getLoadedInternationalAirports(): InternationalAirportRecord[] {
  return loadedAirportsCatalog;
}

export function isFullAirportsCatalogLoaded(): boolean {
  return fullCatalogLoaded;
}

/**
 * Lazily fetches the complete OurAirports global catalog (~3,300+ major & regional
 * international airports) from `/data/international-airports.json` and merges it with
 * any bundled hubs, caching the parsed array in memory.
 */
export async function loadInternationalAirportsCatalog(): Promise<InternationalAirportRecord[]> {
  if (fullCatalogLoaded) return loadedAirportsCatalog;
  if (catalogLoadPromise) return catalogLoadPromise;

  catalogLoadPromise = (async () => {
    try {
      const res = await fetch('/data/international-airports.json', {
        method: 'GET',
        headers: { Accept: 'application/json' },
      });
      if (!res.ok) return loadedAirportsCatalog;
      const json = (await res.json()) as {
        rows?: Array<[string, string, string, string, string, number, number, string, number]>;
      };
      if (!Array.isArray(json?.rows) || json.rows.length === 0) {
        return loadedAirportsCatalog;
      }

      const byIata = new Map<string, InternationalAirportRecord>();
      for (const row of json.rows) {
        if (!Array.isArray(row) || row.length < 9) continue;
        const [iata, icao, name, city, country, lat, lon, regionCode, rawTier] = row;
        if (!iata || !Number.isFinite(lat) || !Number.isFinite(lon)) continue;
        byIata.set(iata, {
          iata,
          icao,
          name,
          city,
          country,
          lat,
          lon,
          region: REGION_CODE_MAP[regionCode] ?? 'apac',
          tier: rawTier === 1 ? 1 : 2,
        });
      }

      // Ensure every bundled MONITORED_AIRPORTS entry is guaranteed Tier 1
      for (const ap of MONITORED_AIRPORTS) {
        const existing = byIata.get(ap.iata);
        byIata.set(ap.iata, existing ? { ...existing, tier: 1 } : { ...ap, tier: 1 });
      }

      loadedAirportsCatalog = Array.from(byIata.values());
      fullCatalogLoaded = true;
      return loadedAirportsCatalog;
    } catch {
      return loadedAirportsCatalog;
    } finally {
      catalogLoadPromise = null;
    }
  })();

  return catalogLoadPromise;
}

// FAA-monitored airports (subset that works with FAA ASWS API)
export const FAA_AIRPORTS = MONITORED_AIRPORTS.filter(
  (a) => a.country === 'USA'
).map((a) => a.iata);

// Severity thresholds
export const DELAY_SEVERITY_THRESHOLDS = {
  minor: { avgDelayMinutes: 15, delayedPct: 15 },
  moderate: { avgDelayMinutes: 30, delayedPct: 30 },
  major: { avgDelayMinutes: 45, delayedPct: 45 },
  severe: { avgDelayMinutes: 60, delayedPct: 60 },
};
