import React, { useEffect, useRef, useState, useMemo } from 'react';
import L from 'leaflet';
import { 
  Map as MapIcon, Layers, Radio, Globe, UploadCloud, Info, CheckCircle2, Clock, 
  XCircle, MapPin, Search, FileText, ChevronRight, Eye, EyeOff, Trash2, HelpCircle, X,
  Navigation, ExternalLink, Image as ImageIcon, Loader2, Crosshair, AlertCircle, Maximize2, Minimize2
} from 'lucide-react';
import type { LandRecord } from '../types';
import { db } from '../lib/firebase';
import { collection, getDocs, deleteDoc, doc, setDoc, onSnapshot } from 'firebase/firestore';
import {
  saveGeoJSONLayerToFirestore,
  loadGeoJSONLayerDoc,
  deleteGeoJSONLayerFromFirestore,
  saveLayerToLocalStorage,
  loadDeployedDefaultGeoJSONs,
  loadGeoJSONLayersFromSnapshotDocs
} from '../lib/geojsonStorage';
import DeleteParcelModal from './DeleteParcelModal';
import {
  CogDriveGridLayer,
  type CogLayerMetadata
} from '../lib/cogDriveLayer';
import {
  getLocalAerialCogConfig,
  getLocalCustomDriveApiKey,
  subscribeAerialCogConfig,
  type AerialCogConfig
} from '../lib/aerialCogStorage';
import { calculateGeometryArea } from '../lib/geoUtils';
import { isBangkinangProjectName } from '../lib/supabaseGeoStorage';

interface InteractiveMapProps {
  onDeleteRecord?: (record: LandRecord, adjustNextParcels: boolean) => Promise<void>;
  records: LandRecord[];
  role?: string | null;
  activeProjectName?: string;
  activeProjectId?: string;
  accessToken?: string;
  loadedGeoJSONs?: LoadedGeoJSON[];
}

interface LoadedGeoJSON {
  id: string;
  name: string;
  type: 'bidang' | 'jalur' | 'tower';
  data: any;
  visible: boolean;
  fieldMapping?: {
    desa?: string;
    span?: string;
    nobid?: string;
    nama?: string;
    tower?: string;
    jalurName?: string;
    rotasi?: string;
  };
  isDefault?: boolean;
  projectId?: string;
  updatedAt?: string;
  driveModifiedTime?: string | null;
  driveFileId?: string | null;
  driveFolderId?: string | null;
  source?: 'drive' | 'upload' | 'deployed' | 'supabase';
  supabaseTable?: string | null;
}

const findPropertyCaseInsensitive = (properties: any, keysToTry: string[]): string => {
  if (!properties) return '';
  const lowerKeys = keysToTry.map(k => k.toLowerCase());
  
  // First, try exact matches (case-sensitive) for performance/precision
  for (const key of keysToTry) {
    if (properties[key] !== undefined && properties[key] !== null) {
      return String(properties[key]).trim();
    }
  }
  
  // Next, try case-insensitive matches
  const propKeys = Object.keys(properties);
  for (const propKey of propKeys) {
    const lowerPropKey = propKey.toLowerCase();
    if (lowerKeys.includes(lowerPropKey)) {
      return String(properties[propKey]).trim();
    }
  }
  
  return '';
};

const getGeoJSONKeys = (geojson: any): string[] => {
  if (!geojson || !geojson.features || !geojson.features.length) return [];
  const keysSet = new Set<string>();
  const sampleCount = Math.min(geojson.features.length, 15);
  for (let i = 0; i < sampleCount; i++) {
    const props = geojson.features[i].properties;
    if (props) {
      Object.keys(props).forEach(k => keysSet.add(k));
    }
  }
  return Array.from(keysSet).sort();
};

const getDesaOfBidang = (properties: any, layer?: LoadedGeoJSON) => {
  if (layer?.fieldMapping?.desa) {
    return String(properties[layer.fieldMapping.desa] || '').trim();
  }
  const found = findPropertyCaseInsensitive(properties, [
    'desa', 'village', 'kelurahan', 'distrik', 'kecamatan', 'kabupaten'
  ]);
  if (found) return found;

  const driven = findPropertyCaseInsensitive(properties, ['driven', 'id_unik', 'code']);
  if (driven) {
    const parts = driven.split('_');
    if (parts.length >= 3) return parts[0].trim();
  }
  return '';
};

const getSpanOfBidang = (properties: any, layer?: LoadedGeoJSON) => {
  if (layer?.fieldMapping?.span) {
    return String(properties[layer.fieldMapping.span] || '').trim();
  }
  const found = findPropertyCaseInsensitive(properties, [
    'span', 'section', 'jalur', 'row', 'koridor', 'corridor'
  ]);
  if (found) return found;

  const driven = findPropertyCaseInsensitive(properties, ['driven', 'id_unik', 'code']);
  if (driven) {
    const parts = driven.split('_');
    if (parts.length >= 3) return parts[1].trim();
  }
  return '';
};

const getNobidOfBidang = (properties: any, layer?: LoadedGeoJSON) => {
  if (layer?.fieldMapping?.nobid && !/^nobiddc$/i.test(layer.fieldMapping.nobid) && properties[layer.fieldMapping.nobid] !== undefined) {
    const mapped = String(properties[layer.fieldMapping.nobid] || '').trim();
    if (mapped) return mapped;
  }
  const found = findPropertyCaseInsensitive(properties, [
    'nobiddis', 'nobidis', 'nobid', 'nobiddc', 'no_bidang', 'no_bid', 'nomorbidang', 'nomerbidang', 'nib', 'nomor', 'nomer'
  ]);
  if (found) return found;

  const driven = findPropertyCaseInsensitive(properties, ['driven', 'id_unik', 'code']);
  if (driven) {
    const parts = driven.split('_');
    if (parts.length >= 3) return parts[parts.length - 1].trim();
  }
  return '';
};

const getRotasiOfBidang = (properties: any, layer?: LoadedGeoJSON): number => {
  if (layer?.fieldMapping?.rotasi && properties[layer.fieldMapping.rotasi] !== undefined) {
    const val = Number(properties[layer.fieldMapping.rotasi]);
    if (!isNaN(val)) return val;
  }
  const foundKey = findPropertyCaseInsensitive(properties, [
    'rotate', 'rotasi', 'rotation', 'rotdetec', 'sudut', 'angle'
  ]);
  if (foundKey && properties[foundKey] !== undefined) {
    const val = Number(properties[foundKey]);
    if (!isNaN(val)) return val;
  }
  return 0;
};

const rotatePolygonCoords = (coords: [number, number][], rotationDeg: number): [number, number][] => {
  if (!rotationDeg || rotationDeg === 0) return coords;

  const count = coords.length > 1 && coords[0][0] === coords[coords.length - 1][0] && coords[0][1] === coords[coords.length - 1][1]
    ? coords.length - 1
    : coords.length;
  if (count <= 0) return coords;

  let sumLng = 0, sumLat = 0;
  for (let i = 0; i < count; i++) {
    sumLng += coords[i][0];
    sumLat += coords[i][1];
  }
  const centerLng = sumLng / count;
  const centerLat = sumLat / count;
  const latScaleFactor = Math.cos(centerLat * Math.PI / 180);

  const angleRad = -rotationDeg * Math.PI / 180;
  const cosA = Math.cos(angleRad);
  const sinA = Math.sin(angleRad);

  return coords.map(([lng, lat]) => {
    const dx = (lng - centerLng) * latScaleFactor;
    const dy = lat - centerLat;
    const rotX = dx * cosA - dy * sinA;
    const rotY = dx * sinA + dy * cosA;

    const newLng = centerLng + (rotX / latScaleFactor);
    const newLat = centerLat + rotY;
    return [newLng, newLat];
  });
};

const getNamaOfBidang = (properties: any, layer?: LoadedGeoJSON) => {
  if (layer?.fieldMapping?.nama) {
    return String(properties[layer.fieldMapping.nama] || '').trim();
  }
  return findPropertyCaseInsensitive(properties, [
    'namafinal', 'nama_final', 'nama', 'nama_pemilik', 'pemilik', 'owner', 'name'
  ]);
};

const getTowerNum = (properties: any, layer?: LoadedGeoJSON) => {
  if (layer?.fieldMapping?.tower) {
    return String(properties[layer.fieldMapping.tower] || '').trim();
  }
  return findPropertyCaseInsensitive(properties, [
    'towernumb', 'tower', 'label', 'name', 'id_tower', 'nomor_tower'
  ]);
};

const getJalurName = (properties: any, layer?: LoadedGeoJSON) => {
  if (layer?.fieldMapping?.jalurName) {
    return String(properties[layer.fieldMapping.jalurName] || '').trim();
  }
  return findPropertyCaseInsensitive(properties, [
    'nama', 'name', 'jalur', 'corridor', 'row'
  ]);
};

const normalizeDesa = (val: any): string => {
  if (!val) return '';
  return String(val)
    .toLowerCase()
    .trim()
    .replace(/^(desa|kelurahan|kel|dsa)\.?\s+/i, '')
    .replace(/[^a-z0-9]/g, '');
};

const normalizeSpan = (val: any): string => {
  if (!val) return '';
  let s = String(val).toLowerCase().trim();
  s = s.replace(/^span\s*/i, '');
  const m = s.match(/(?:t(?:ower|wr)?\.?\s*)?(\d+)([a-z]?)\s*(?:[-–—/]|s\/d|sampai|to)\s*(?:t(?:ower|wr)?\.?\s*)?(\d+)([a-z]?)/i);
  if (m) {
    const t1Num = m[1].replace(/^0+/, '') || '0';
    const t1Suffix = m[2] || '';
    let t2Num = m[3].replace(/^0+/, '') || '0';
    const t2Suffix = m[4] || '';
    if (t2Num.length < t1Num.length && /^\d+$/.test(t1Num) && /^\d+$/.test(t2Num)) {
      t2Num = t1Num.substring(0, t1Num.length - t2Num.length) + t2Num;
    }
    return `t${t1Num}${t1Suffix}t${t2Num}${t2Suffix}`;
  }
  return s.replace(/\b0+(\d+)/g, '$1').replace(/[^a-z0-9]/g, '');
};

const normalizeNobid = (val: any): string => {
  if (val === undefined || val === null || val === '') return '';
  const str = String(val).trim().replace(/^0+([1-9a-z])/i, '$1').replace(/^0+$/, '0');
  return str || '0';
};

const normalizeNoSpaces = (val: any): string => {
  return String(val || '').trim().toLowerCase().replace(/[\s\-_.,\/]/g, '');
};

const checkRecordMatch = (featProps: any, record: LandRecord, layer?: LoadedGeoJSON): boolean => {
  if (!featProps || !record) return false;

  const rDesa = normalizeDesa(record.DESA);
  const rSpan = normalizeSpan(record.SPAN);
  const rNobid = normalizeNobid(record.NOBID);

  const fDesa = normalizeDesa(getDesaOfBidang(featProps, layer));
  const fSpan = normalizeSpan(getSpanOfBidang(featProps, layer));
  const fNobid = normalizeNobid(getNobidOfBidang(featProps, layer));

  // 1. Check composite CODE / ID_UNIK / DRIVEN match if explicitly defined on record
  const rCode = normalizeNoSpaces(record.CODE || record.ID_UNIK || '');
  if (rCode) {
    const fDriven = normalizeNoSpaces(
      findPropertyCaseInsensitive(featProps, ['driven', 'id_unik', 'code', 'key', 'id_bidang'])
    );
    if (fDriven && fDriven === rCode) {
      return true;
    }
  }

  // 2. Strict 3-combination check: DESA + SPAN + NOBID
  if (rNobid && rSpan && rDesa) {
    if (fNobid && fSpan && fDesa) {
      const nobidMatch = fNobid === rNobid;
      const spanMatch = fSpan === rSpan || fSpan.includes(rSpan) || rSpan.includes(fSpan);
      const desaMatch = fDesa === rDesa || fDesa.includes(rDesa) || rDesa.includes(fDesa);

      return nobidMatch && spanMatch && desaMatch;
    }
  }

  // 3. Fallback: If SPAN or DESA is missing from properties, require NOBID to match strictly
  // plus any DESA or SPAN that is present on both sides
  if (rNobid && fNobid && fNobid === rNobid) {
    if (rDesa && fDesa && !(fDesa === rDesa || fDesa.includes(rDesa) || rDesa.includes(fDesa))) {
      return false;
    }
    if (rSpan && fSpan && !(fSpan === rSpan || fSpan.includes(rSpan) || rSpan.includes(fSpan))) {
      return false;
    }
    return true;
  }

  return false;
};

export default function InteractiveMap({ records, role, activeProjectName, activeProjectId, accessToken, loadedGeoJSONs: propLoadedGeoJSONs, onDeleteRecord }: InteractiveMapProps) {
  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const geojsonLayersRef = useRef<{ [key: string]: L.GeoJSON }>({});
  const cogLayerRef = useRef<CogDriveGridLayer | null>(null);

  // Aerial Photo COG (Google Drive Streaming — synced per activeProjectId via Firestore)
  const cogProjectKey = activeProjectId || activeProjectName || 'default';
  const [cogConfig, setCogConfig] = useState<AerialCogConfig | null>(() => getLocalAerialCogConfig(cogProjectKey));
  const [cogEnabled, setCogEnabled] = useState<boolean>(() => getLocalAerialCogConfig(cogProjectKey)?.enabled ?? true);
  const [cogOpacity, setCogOpacity] = useState<number>(() => getLocalAerialCogConfig(cogProjectKey)?.opacity ?? 1);
  const [customDriveApiKey, setCustomDriveApiKey] = useState<string>(() => getLocalCustomDriveApiKey());
  const [cogMeta, setCogMeta] = useState<CogLayerMetadata | null>(null);
  const [cogError, setCogError] = useState<string | null>(null);
  const [cogActiveTiles, setCogActiveTiles] = useState<number>(0);
  
  // States
  const [basemap, setBasemap] = useState<'osm' | 'satelit' | 'google'>('google');
  const [isFullPage, setIsFullPage] = useState<boolean>(false);
  const isParentManagedGeoJSON = propLoadedGeoJSONs !== undefined;
  const [loadedGeoJSONs, setLoadedGeoJSONs] = useState<LoadedGeoJSON[]>(propLoadedGeoJSONs || []);

  // Sync propLoadedGeoJSONs directly when managed by App.tsx (strictly scoped per activeProjectId & synced via Firestore)
  useEffect(() => {
    if (propLoadedGeoJSONs !== undefined) {
      setLoadedGeoJSONs(propLoadedGeoJSONs);
    }
  }, [propLoadedGeoJSONs]);

  // Reset auto-fit tracking whenever active project changes so the map zooms to the newly selected jalur
  useEffect(() => {
    fittedLayersRef.current = [];
  }, [activeProjectId]);

  // Full Page mode: lock body scroll, listen for Escape key, and refresh Leaflet viewport size cleanly
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && isFullPage) {
        setIsFullPage(false);
      }
    };

    if (isFullPage) {
      document.body.style.overflow = 'hidden';
      window.addEventListener('keydown', handleKeyDown);
    } else {
      document.body.style.overflow = '';
    }

    const t1 = setTimeout(() => {
      if (mapRef.current && (mapRef.current as any)._mapPane) {
        mapRef.current.invalidateSize();
      }
    }, 60);
    const t2 = setTimeout(() => {
      if (mapRef.current && (mapRef.current as any)._mapPane) {
        mapRef.current.invalidateSize();
      }
    }, 240);

    return () => {
      clearTimeout(t1);
      clearTimeout(t2);
      document.body.style.overflow = '';
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isFullPage]);
  const [selectedRecord, setSelectedRecord] = useState<LandRecord | null>(null);
  const [recordToDelete, setRecordToDelete] = useState<LandRecord | null>(null);
  const [selectedFeatureProps, setSelectedFeatureProps] = useState<any | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedDesa, setSelectedDesa] = useState<string>('ALL');
  const [configuringLayer, setConfiguringLayer] = useState<LoadedGeoJSON | null>(null);
  const [tempMapping, setTempMapping] = useState<any>({});
  const [activeSubTab, setActiveSubTab] = useState<'peta' | 'geojson'>('peta');
  const fittedLayersRef = useRef<string[]>([]);
  const [selectedCoordinates, setSelectedCoordinates] = useState<{ lat: number; lng: number } | null>(null);
  const [selectedGeomArea, setSelectedGeomArea] = useState<number | null>(null);

  // Link URL to open Google Maps with precise pin
  const googleMapsUrl = useMemo(() => {
    if (selectedCoordinates && selectedCoordinates.lat && selectedCoordinates.lng) {
      return `https://www.google.com/maps?q=${selectedCoordinates.lat},${selectedCoordinates.lng}&z=19`;
    }
    if (selectedRecord) {
      const q = [
        selectedRecord.DESA ? `Desa ${selectedRecord.DESA}` : '',
        selectedRecord.KECAMATAN ? `Kecamatan ${selectedRecord.KECAMATAN}` : '',
        'Jawa Tengah, Indonesia'
      ].filter(Boolean).join(', ');
      return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(q)}`;
    }
    if (selectedFeatureProps) {
      const desa = selectedFeatureProps.DESA || selectedFeatureProps.Desa || selectedFeatureProps.desa;
      if (desa) {
        return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`Desa ${desa}, Indonesia`)}`;
      }
    }
    return null;
  }, [selectedCoordinates, selectedRecord, selectedFeatureProps]);

  // Unique list of Desas for filtering
  const desas = useMemo(() => {
    const list = new Set<string>();
    records.forEach(r => { if (r.DESA) list.add(r.DESA); });
    return ['ALL', ...Array.from(list).sort()];
  }, [records]);

  // Filtered records for the list below/side
  const filteredRecords = useMemo(() => {
    return records.filter(r => {
      const matchDesa = selectedDesa === 'ALL' || r.DESA === selectedDesa;
      const q = searchQuery.toLowerCase().trim();
      const matchSearch = !q || 
        (r.NAMA || '').toLowerCase().includes(q) ||
        (r.DESA || '').toLowerCase().includes(q) ||
        (r.SPAN || '').toLowerCase().includes(q) ||
        (r.NOBID || '').toLowerCase().includes(q) ||
        (r.CODE || '').toLowerCase().includes(q);
      return matchDesa && matchSearch;
    });
  }, [records, selectedDesa, searchQuery]);

  // Handle invalidating map size when tab switches to 'peta'
  useEffect(() => {
    if (activeSubTab === 'peta' && mapRef.current) {
      const timer = setTimeout(() => {
        if (mapRef.current && (mapRef.current as any)._mapPane) {
          mapRef.current.invalidateSize();
        }
      }, 100);
      return () => clearTimeout(timer);
    }
  }, [activeSubTab]);

  // Reset sub-tab if guest user somehow navigates to geojson tab
  useEffect(() => {
    if (role === 'GUEST' && activeSubTab === 'geojson') {
      setActiveSubTab('peta');
    }
  }, [role, activeSubTab]);

  // Leaflet Tile Layers
  const tileLayers = useRef<{ osm: L.TileLayer; satelit: L.TileLayer; google: L.TileLayer } | null>(null);

  // Initialize Map
  useEffect(() => {
    if (!mapContainerRef.current || mapRef.current) return;

    // Center map around a default Central Java coordinate (Jelok area / Salatiga / Boyolali)
    const defaultCenter: L.LatLngExpression = [-7.3, 110.5]; 
    const map = L.map(mapContainerRef.current, {
      center: defaultCenter,
      zoom: 12,
      zoomControl: false,
      maxZoom: 22
    });

    L.control.zoom({ position: 'topright' }).addTo(map);

    const osm = L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{y}/{x}.png', {
      maxZoom: 22,
      maxNativeZoom: 19,
      attribution: '&copy; <a href="https://openstreetmap.org">OpenStreetMap</a> contributors'
    });

    const satelit = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', {
      maxZoom: 22,
      maxNativeZoom: 19,
      attribution: 'Tiles &copy; Esri'
    });

    const google = L.tileLayer('https://mt1.google.com/vt/lyrs=y&x={x}&y={y}&z={z}', {
      maxZoom: 22,
      maxNativeZoom: 21,
      attribution: '&copy; Google Maps'
    });

    // Add google layer by default
    google.addTo(map);
    tileLayers.current = { osm, satelit, google };
    mapRef.current = map;

    // Trigger invalidateSize after container finishes mounting/animating
    const initTimer = setTimeout(() => {
      if (mapRef.current && (mapRef.current as any)._mapPane) {
        mapRef.current.invalidateSize();
      }
    }, 200);

    const handleResize = () => {
      if (mapRef.current && (mapRef.current as any)._mapPane) {
        mapRef.current.invalidateSize();
      }
    };
    window.addEventListener('resize', handleResize);

    // Real-time synchronization of custom GeoJSON layers from Firestore (standalone mode only; App.tsx already manages this when propLoadedGeoJSONs is passed)
    const unsubscribe = isParentManagedGeoJSON
      ? () => {}
      : onSnapshot(collection(db, 'geojson_layers'), async (snapshot) => {
          const customLayers = await loadGeoJSONLayersFromSnapshotDocs(snapshot.docs);

          const mergedMap = new Map<string, LoadedGeoJSON>();
          try {
            const localLayers: LoadedGeoJSON[] = JSON.parse(localStorage.getItem('local_geojson_layers') || '[]');
            localLayers.forEach(l => mergedMap.set(l.id, l));
          } catch (e) {}
          customLayers.forEach(c => {
            const existing = mergedMap.get(c.id);
            mergedMap.set(c.id, {
              ...existing,
              ...c,
              name: c.name || existing?.name || '',
              data: (c.data?.features?.length ? c.data : (existing?.data || c.data)),
              type: c.type || existing?.type || 'bidang',
              fieldMapping: c.fieldMapping || existing?.fieldMapping || null,
              projectId: c.projectId || existing?.projectId || 'global'
            });
          });
          const combinedCustomLayers = Array.from(mergedMap.values());

          setLoadedGeoJSONs(prev => {
            const defaults = prev.filter(p => p.isDefault);
            const activeCustomIds = combinedCustomLayers.map(c => c.id);

            // Remove any deleted layers from Leaflet map
            prev.forEach(g => {
              if (!g.isDefault && !activeCustomIds.includes(g.id)) {
                if (mapRef.current && geojsonLayersRef.current[g.id]) {
                  mapRef.current.removeLayer(geojsonLayersRef.current[g.id]);
                  delete geojsonLayersRef.current[g.id];
                }
              }
            });

            return [...defaults, ...combinedCustomLayers];
          });
        }, (err) => {
          console.warn('Error listening to geojson_layers collection:', err);
        });

    return () => {
      clearTimeout(initTimer);
      window.removeEventListener('resize', handleResize);
      unsubscribe();
      if (mapRef.current) {
        try {
          mapRef.current.stop();
          mapRef.current.remove();
        } catch {}
        mapRef.current = null;
      }
    };
  }, []);

  // Load project-specific static GeoJSON files dynamically only in standalone mode (when App.tsx doesn't manage layers)
  useEffect(() => {
    if (!mapRef.current || isParentManagedGeoJSON) return;

    const loadProjectGeoJSONs = async () => {
      // 1. Remove previous default/project-specific layers
      setLoadedGeoJSONs(prev => {
        const customOnly = prev.filter(p => !p.isDefault);
        const defaults = prev.filter(p => p.isDefault);
        
        // Remove default layers from map
        defaults.forEach(d => {
          if (mapRef.current && geojsonLayersRef.current[d.id]) {
            mapRef.current.removeLayer(geojsonLayersRef.current[d.id]);
            delete geojsonLayersRef.current[d.id];
          }
          fittedLayersRef.current = fittedLayersRef.current.filter(fid => fid !== d.id);
        });
        
        return customOnly;
      });

      // 2. Load default deployed files via loadDeployedDefaultGeoJSONs helper
      const defaultDeployed = await loadDeployedDefaultGeoJSONs();
      defaultDeployed.forEach(d => {
        handleAddGeoJSON(d.data, d.name, d.type, true, d.id);
      });

      // 3. Prepare fallback paths to test for the active project
      const projName = activeProjectName || '';
      const normalizedProj = projName.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');

      // Helper to fetch file from list of paths sequentially
      const tryFetchFile = async (paths: string[]) => {
        for (const p of paths) {
          try {
            const res = await fetch(encodeURI(p));
            if (res.ok) {
              const contentType = res.headers.get('content-type') || '';
              if (contentType.includes('html')) continue;
              const data = await res.json();
              return { data, path: p };
            }
          } catch (e) {
            // Try next path
          }
        }
        return null;
      };

      // Define candidatos for Tapak Tower
      const towerCandidates = projName ? [
        `/geojson/${projName}_TAPAK_TOWER.geojson`,
        `/geojson/${projName}_tapak_tower.geojson`,
        `/geojson/${projName}_TOWER.geojson`,
        `/geojson/${projName}_tower.geojson`,
        `/geojson/${normalizedProj}_tapak_tower.geojson`,
        `/geojson/${normalizedProj}_tower.geojson`,
      ] : [];
      towerCandidates.push('/geojson/tapak_tower.geojson'); // fallback

      // Define candidatos for Jalur Koridor
      const jalurCandidates = projName ? [
        `/geojson/${projName}_JALUR_UTUH.geojson`,
        `/geojson/${projName}_jalur_utuh.geojson`,
        `/geojson/${projName}_JALUR.geojson`,
        `/geojson/${projName}_jalur.geojson`,
        `/geojson/${normalizedProj}_jalur_utuh.geojson`,
        `/geojson/${normalizedProj}_jalur.geojson`,
      ] : [];
      jalurCandidates.push('/geojson/jalur_utuh.geojson'); // fallback

      // Define candidatos for Bidang Tanah
      const bidangCandidates = projName ? [
        `/geojson/${projName}_BIDANG_WARGA.geojson`,
        `/geojson/${projName}_bidang_warga.geojson`,
        `/geojson/${projName}_BIDANG_TANAH.geojson`,
        `/geojson/${projName}_bidang_tanah.geojson`,
        `/geojson/${projName}_BIDANG.geojson`,
        `/geojson/${projName}_bidang.geojson`,
        `/geojson/${normalizedProj}_bidang_warga.geojson`,
        `/geojson/${normalizedProj}_bidang_tanah.geojson`,
        `/geojson/${normalizedProj}_bidang.geojson`,
      ] : [];
      bidangCandidates.push('/geojson/bidang_tanah.geojson'); // fallback

      // Load Tower Layer
      const towerRes = await tryFetchFile(towerCandidates);
      if (towerRes) {
        const isFallback = towerRes.path.endsWith('/geojson/tapak_tower.geojson');
        const displayName = isFallback 
          ? 'Tapak Tower (Default)' 
          : `Tapak Tower (${projName})`;
        handleAddGeoJSON(towerRes.data, displayName, 'tower', true);
      }

      // Load Jalur Layer
      const jalurRes = await tryFetchFile(jalurCandidates);
      if (jalurRes) {
        const isFallback = jalurRes.path.endsWith('/geojson/jalur_utuh.geojson');
        const displayName = isFallback 
          ? 'Jalur Transmisi (Default)' 
          : `Jalur Transmisi (${projName})`;
        handleAddGeoJSON(jalurRes.data, displayName, 'jalur', true);
      }

      // Load Bidang Layer
      const bidangRes = await tryFetchFile(bidangCandidates);
      if (bidangRes) {
        const isFallback = bidangRes.path.endsWith('/geojson/bidang_tanah.geojson');
        const displayName = isFallback 
          ? 'Semua Bidang Tanah (Default)' 
          : `Bidang Tanah (${projName})`;
        handleAddGeoJSON(bidangRes.data, displayName, 'bidang', true);
      }
    };

    loadProjectGeoJSONs();
  }, [activeProjectName, activeProjectId]);

  // Sync Basemap Change
  useEffect(() => {
    if (!mapRef.current || !tileLayers.current) return;
    const { osm, satelit, google } = tileLayers.current;

    // Safely remove all layers to prevent overlays
    mapRef.current.removeLayer(osm);
    mapRef.current.removeLayer(satelit);
    mapRef.current.removeLayer(google);

    if (basemap === 'osm') {
      osm.addTo(mapRef.current);
    } else if (basemap === 'satelit') {
      satelit.addTo(mapRef.current);
    } else {
      google.addTo(mapRef.current);
    }
  }, [basemap]);

  // Subscribe to per-project Aerial COG Drive config in Firestore (synced across all accounts & Guests)
  useEffect(() => {
    const localInit = getLocalAerialCogConfig(cogProjectKey);
    setCogConfig(localInit);
    setCogEnabled(localInit?.enabled ?? true);
    setCogOpacity(localInit?.opacity ?? 1);
    setCogMeta(null);
    setCogError(null);

    const unsubscribe = subscribeAerialCogConfig(cogProjectKey, (cloudCfg, cloudApiKey) => {
      setCustomDriveApiKey(cloudApiKey || '');
      setCogConfig(cloudCfg);
      if (cloudCfg) {
        setCogEnabled(cloudCfg.enabled ?? true);
        setCogOpacity(cloudCfg.opacity ?? 1);
      } else {
        setCogMeta(null);
      }
    });

    return () => unsubscribe();
  }, [cogProjectKey]);

  // Attach / Update Google Drive COG Streaming Layer on InteractiveMap
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !(map as any)._mapPane) return;

    if (cogLayerRef.current) {
      try {
        map.removeLayer(cogLayerRef.current);
      } catch {
        // ignore
      }
      cogLayerRef.current = null;
    }

    setCogActiveTiles(0);
    setCogError(null);

    if (!cogConfig?.fileId || !cogEnabled) {
      return;
    }

    let cancelled = false;
    const layer = new CogDriveGridLayer({
      fileId: cogConfig.fileId,
      accessToken,
      googleApiKey: customDriveApiKey,
      epsgOverride: cogConfig.epsgOverride || '',
      opacity: cogOpacity,
      zIndex: 200,
      onMetadataLoaded: (meta) => {
        if (!cancelled) {
          setCogMeta(meta);
          setCogError(null);
        }
      },
      onError: (msg) => {
        if (!cancelled) {
          setCogError(msg);
        }
      },
      onTileActivity: (count) => {
        if (!cancelled) {
          setCogActiveTiles(count);
        }
      }
    });

    layer.addTo(map);
    cogLayerRef.current = layer;

    layer.initMetadata().catch(() => {
      // handled by onError
    });

    return () => {
      cancelled = true;
      if (cogLayerRef.current === layer) {
        try {
          map.removeLayer(layer);
        } catch {
          // ignore
        }
        cogLayerRef.current = null;
      }
    };
  }, [cogConfig?.fileId, cogConfig?.epsgOverride, cogEnabled, accessToken, customDriveApiKey]);

  // Instant opacity update without re-fetching tiles
  useEffect(() => {
    if (cogLayerRef.current) {
      cogLayerRef.current.setOpacity(cogOpacity);
    }
  }, [cogOpacity]);

  const handleZoomToCog = () => {
    if (!cogMeta?.boundsLatLng?.isValid()) return;
    if (mapRef.current && (mapRef.current as any)._mapPane) {
      mapRef.current.flyToBounds(cogMeta.boundsLatLng, { padding: [30, 30], maxZoom: 18, duration: 0.6 });
    }
  };

  const formatCogFileSize = (bytes?: number) => {
    if (!bytes || !Number.isFinite(bytes)) return '';
    if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
    if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
    return `${(bytes / 1024).toFixed(0)} KB`;
  };

  const isLineTapakTowerLayer = (layer?: { type?: string; name?: string }) =>
    Boolean(layer && layer.type === 'jalur' && /tower|tapak|tiang/i.test(layer.name || ''));

  const hasLineTapakTower = useMemo(
    () => loadedGeoJSONs.some((l) => isLineTapakTowerLayer(l)),
    [loadedGeoJSONs]
  );

  // Custom styling generator for GeoJSON features
  const getFeatureStyle = (type: 'bidang' | 'jalur' | 'tower', isHighlighted: boolean, isTapakLine = false) => {
    if (isTapakLine) {
      return {
        color: isHighlighted ? '#fbbf24' : '#ef4444', // Crisp solid red for Line Tapak Tower (kotak + silang X)
        weight: isHighlighted ? 3 : 2.2,
        opacity: 0.95,
        fillOpacity: 0
      };
    }

    if (type === 'jalur') {
      return {
        color: '#f97316', // Orange
        weight: isHighlighted ? 6 : 4,
        opacity: 0.85,
        dashArray: '8, 6',
        fillColor: '#fdba74',
        fillOpacity: 0.15
      };
    }

    // Default 'bidang' styles
    return {
      color: isHighlighted ? '#f59e0b' : '#10b981', // Vivid Amber/Gold if selected, Emerald if regular
      weight: isHighlighted ? 5 : 2,
      opacity: isHighlighted ? 1.0 : 0.85,
      fillColor: isHighlighted ? '#fef08a' : '#34d399',
      fillOpacity: isHighlighted ? 0.65 : 0.25
    };
  };

  // Helper to trigger highlights and updates when map GeoJSON layers are loaded/interacted with
  const handleAddGeoJSON = async (
    data: any, 
    name: string, 
    type: 'bidang' | 'jalur' | 'tower', 
    isDefault: boolean = false, 
    existingId?: string
  ) => {
    const id = existingId || `${type}_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
    const newLayer: LoadedGeoJSON = { id, name, type, data, visible: true, isDefault };
    
    setLoadedGeoJSONs(prev => {
      // Avoid duplicate defaults by checking name
      if (prev.some(p => p.name === name)) return prev;
      return [...prev, newLayer];
    });

    if (!isDefault && !existingId) {
      saveLayerToLocalStorage(newLayer);
      try {
        await saveGeoJSONLayerToFirestore({
          id,
          name,
          type,
          data,
          visible: true,
          projectId: activeProjectId || 'global'
        });
      } catch (err) {
        console.error('Gagal menyimpan GeoJSON ke Firestore:', err);
      }
    }
  };

  const recordsRef = useRef(records);
  useEffect(() => {
    recordsRef.current = records;
  }, [records]);

  // Function to remove a GeoJSON layer from the map and state
  const handleRemoveGeoJSON = async (id: string) => {
    const layer = loadedGeoJSONs.find(g => g.id === id);
    if (layer && !layer.isDefault) {
      try {
        await deleteGeoJSONLayerFromFirestore(id, (layer as any).chunked);
      } catch (err) {
        console.error('Gagal menghapus GeoJSON dari Firestore:', err);
      }
    }
    if (mapRef.current && geojsonLayersRef.current[id]) {
      try {
        geojsonLayersRef.current[id].eachLayer((l: any) => {
          l.closeTooltip?.();
          l.closePopup?.();
        });
        mapRef.current.removeLayer(geojsonLayersRef.current[id]);
      } catch (e) {}
      delete geojsonLayersRef.current[id];
    }
    fittedLayersRef.current = fittedLayersRef.current.filter(fid => fid !== id);
    setLoadedGeoJSONs(prev => prev.filter(g => g.id !== id));
  };

  // Toggle visibility of loaded GeoJSON layers
  const handleToggleVisibility = (id: string) => {
    setLoadedGeoJSONs(prev => prev.map(g => {
      if (g.id !== id) return g;
      const nextVisible = !g.visible;
      if (mapRef.current && geojsonLayersRef.current[id]) {
        try {
          if (nextVisible) {
            geojsonLayersRef.current[id].addTo(mapRef.current);
          } else {
            geojsonLayersRef.current[id].eachLayer((l: any) => {
              l.closeTooltip?.();
              l.closePopup?.();
            });
            mapRef.current.removeLayer(geojsonLayersRef.current[id]);
          }
        } catch (e) {}
      }
      return { ...g, visible: nextVisible };
    }));
  };

  // Render & sync Leaflet GeoJSON Layers with loadedGeoJSONs state
  useEffect(() => {
    if (!mapRef.current) return;
    const map = mapRef.current;

    const currentLayerIds = new Set(loadedGeoJSONs.map(g => g.id));

    // 1. Remove layers that no longer exist in loadedGeoJSONs
    Object.keys(geojsonLayersRef.current).forEach(id => {
      if (!currentLayerIds.has(id)) {
        const layerToRemove = geojsonLayersRef.current[id];
        if (layerToRemove) {
          try {
            layerToRemove.eachLayer((l: any) => {
              l.closeTooltip?.();
              l.closePopup?.();
            });
            if (map.hasLayer(layerToRemove)) {
              map.removeLayer(layerToRemove);
            }
          } catch (e) {}
          delete geojsonLayersRef.current[id];
        }
      }
    });

    // 2. Add or update layers from loadedGeoJSONs
    loadedGeoJSONs.forEach(layer => {
      if (!layer.data) return;

      const renderKey = JSON.stringify({
        fieldMapping: layer.fieldMapping || {},
        name: layer.name,
        updatedAt: layer.updatedAt || '',
        driveModifiedTime: layer.driveModifiedTime || '',
        featureCount: Array.isArray(layer.data?.features) ? layer.data.features.length : 0
      });
      let leafLayer = geojsonLayersRef.current[layer.id];

      // Re-create layer if fieldMapping or underlying Drive/Firestore GeoJSON data updated
      if (leafLayer && (leafLayer as any)._mappingKey !== renderKey) {
        try {
          leafLayer.eachLayer((l: any) => {
            l.closeTooltip?.();
            l.closePopup?.();
          });
          if (map.hasLayer(leafLayer)) {
            map.removeLayer(leafLayer);
          }
        } catch (e) {}
        delete geojsonLayersRef.current[layer.id];
        leafLayer = undefined;
      }

      if (!leafLayer) {
        const isTapakLine = isLineTapakTowerLayer(layer);
        leafLayer = L.geoJSON(layer.data, {
          // Point layer style: Tower Point is transparent (label-only!) so it never covers the Line Tapak Tower (☒) cross
          pointToLayer: (feature, latlng) => {
            const props = feature?.properties || {};
            const isTowerLike =
              layer.type === 'tower' ||
              /tower|tapak|tiang/i.test(layer.name || '') ||
              Boolean(getTowerNum(props, layer));

            if (isTowerLike) {
              const label = getTowerNum(props, layer) || findPropertyCaseInsensitive(props, ['name', 'nama', 'label', 'kode', 'id']) || 'T';
              const towerHtml = `
                <div class="flex flex-col items-center justify-center pointer-events-auto">
                  <div class="px-1.5 py-0.5 bg-red-600/95 text-white font-mono text-[10px] font-black rounded border border-white/90 whitespace-nowrap shadow-md hover:scale-110 transition-transform leading-tight">
                    ${label}
                  </div>
                </div>
              `;
              const icon = L.divIcon({
                html: towerHtml,
                className: 'custom-tower-label-only',
                iconSize: [44, 20],
                iconAnchor: [22, 22]
              });

              return L.marker(latlng, { icon, zIndexOffset: 500 });
            }

            // Generic visible Point/MultiPoint marker (never falls back to broken default Leaflet marker-icon.png)
            const pointLabel = findPropertyCaseInsensitive(props, [
              'label', 'name', 'nama', 'nobid', 'no_bidang', 'kode', 'code', 'titik', 'id'
            ]);
            if (pointLabel) {
              const ptHtml = `
                <div class="flex flex-col items-center justify-center">
                  <div class="px-1.5 py-0.5 bg-slate-900/90 text-sky-200 font-mono text-[9px] font-bold rounded border border-sky-400/50 whitespace-nowrap shadow">
                    ${pointLabel}
                  </div>
                </div>
              `;
              return L.marker(latlng, {
                icon: L.divIcon({
                  html: ptHtml,
                  className: 'custom-point-marker',
                  iconSize: [40, 18],
                  iconAnchor: [20, 9]
                }),
                zIndexOffset: 450
              });
            }

            return L.circleMarker(latlng, {
              radius: 5,
              fillColor: '#38bdf8',
              color: '#ffffff',
              weight: 1.5,
              opacity: 0.9,
              fillOpacity: 0.75
            });
          },

          // Initial style
          style: () => {
            return getFeatureStyle(layer.type, false, isTapakLine);
          },

          // Interaction logic
          onEachFeature: (feature, fLayer) => {
            const properties = feature.properties || {};
            let tooltipText = '';

            if (layer.type === 'tower') {
              const name = getTowerNum(properties, layer) || 'Tower';
              tooltipText = `<strong>Tapak Tower: ${name}</strong>`;
              if (properties.KETERANGAN) tooltipText += `<br/><span class="text-xs">${properties.KETERANGAN}</span>`;
              fLayer.bindTooltip(tooltipText, { permanent: false, direction: 'top', className: 'custom-map-tooltip' });

              fLayer.on('click', (e) => {
                if (e) {
                  L.DomEvent.stopPropagation(e);
                }
                setSelectedFeatureProps(properties);
                setSelectedGeomArea(null);
                const anyFLayer = fLayer as any;
                if (typeof anyFLayer.getLatLng === 'function') {
                  const latlng = anyFLayer.getLatLng();
                  setSelectedCoordinates({ lat: Number(latlng.lat.toFixed(6)), lng: Number(latlng.lng.toFixed(6)) });
                }
              });
            } else if (layer.type === 'jalur') {
              const lineName = getJalurName(properties, layer) || 'Jalur ROW';
              tooltipText = `<strong>${lineName}</strong>`;
              fLayer.bindTooltip(tooltipText, { className: 'custom-map-tooltip' });
            } else {
              // Bidang/Parcel
              const nobid = getNobidOfBidang(properties, layer) || 'N/A';
              const owner = getNamaOfBidang(properties, layer) || 'N/A';
              const desa = getDesaOfBidang(properties, layer) || 'N/A';
              const span = getSpanOfBidang(properties, layer) || 'N/A';
              const rot = getRotasiOfBidang(properties, layer);
              const geomAreaSqm = calculateGeometryArea(feature);
              const isBkMap = isBangkinangProjectName(activeProjectName);
              const formattedGeomArea = geomAreaSqm > 0
                ? (isBkMap ? (Math.round(geomAreaSqm * 100) / 100) : Math.round(geomAreaSqm))
                : null;

              tooltipText = `
                <div class="p-1 text-slate-100 font-sans">
                  <p class="font-bold text-xs border-b border-white/20 pb-1 mb-1 text-amber-300">Bidang No. ${nobid}</p>
                  <p class="text-[10px]"><span class="text-slate-400">Pemilik:</span> ${owner}</p>
                  <p class="text-[10px]"><span class="text-slate-400">Desa:</span> ${desa}</p>
                  <p class="text-[10px]"><span class="text-slate-400">Span:</span> ${span}</p>
                  ${formattedGeomArea !== null ? `<p class="text-[10px]"><span class="text-slate-400">Luas:</span> ${isBkMap ? formattedGeomArea.toFixed(2) : formattedGeomArea.toLocaleString('id-ID', { maximumFractionDigits: 0 })} m&sup2;</p>` : ''}
                  ${rot !== 0 ? `<p class="text-[10px]"><span class="text-amber-300 font-semibold">Rotasi:</span> ${rot}°</p>` : ''}
                </div>
              `;
              fLayer.bindTooltip(tooltipText, { className: 'custom-map-tooltip-dark' });

              // Click Handler
              fLayer.on('click', (e) => {
                if (e) {
                  L.DomEvent.stopPropagation(e);
                }
                setSelectedFeatureProps(properties);
                setSelectedGeomArea(formattedGeomArea);

                // Determine coordinates of the clicked feature (centroid / point)
                let coords: { lat: number; lng: number } | null = null;
                const anyFLayer = fLayer as any;
                try {
                  if (typeof anyFLayer.getBounds === 'function') {
                    const bounds = anyFLayer.getBounds();
                    if (bounds && bounds.isValid()) {
                      const center = bounds.getCenter();
                      coords = { lat: Number(center.lat.toFixed(6)), lng: Number(center.lng.toFixed(6)) };
                    }
                  } else if (typeof anyFLayer.getLatLng === 'function') {
                    const latlng = anyFLayer.getLatLng();
                    coords = { lat: Number(latlng.lat.toFixed(6)), lng: Number(latlng.lng.toFixed(6)) };
                  }
                } catch (err) {}

                if (!coords && e && (e as any).latlng) {
                  const evll = (e as any).latlng;
                  coords = { lat: Number(evll.lat.toFixed(6)), lng: Number(evll.lng.toFixed(6)) };
                }

                if (coords) {
                  setSelectedCoordinates(coords);
                }

                // Auto-select corresponding LandRecord if matched using latest records ref
                const currentRecords = recordsRef.current || [];
                const matched = currentRecords.find(r => checkRecordMatch(properties, r, layer));

                // If no spreadsheet record matches, zoom directly to the clicked raw feature
                if (!matched && mapRef.current && (mapRef.current as any)._mapPane) {
                  try {
                    if (anyFLayer.getBounds) {
                      mapRef.current.fitBounds(anyFLayer.getBounds(), { padding: [40, 40], maxZoom: 19 });
                    } else if (anyFLayer.getLatLng) {
                      mapRef.current.setView(anyFLayer.getLatLng(), 19);
                    }
                  } catch (err) {}
                }

                setSelectedRecord(matched || null);
              });
            }
          }
        });

        (leafLayer as any)._mappingKey = renderKey;
        geojsonLayersRef.current[layer.id] = leafLayer;
      }

      // Sync layer visibility on map: when managed by App.tsx, layers are already strictly filtered for activeProjectId
      const isProjectMatch =
        isParentManagedGeoJSON ||
        Boolean(layer.isDefault) ||
        !layer.projectId ||
        layer.projectId === 'global' ||
        !activeProjectId ||
        layer.projectId === activeProjectId;
      const shouldBeVisible = layer.visible && isProjectMatch;

      if (shouldBeVisible) {
        if (!map.hasLayer(leafLayer)) {
          leafLayer.addTo(map);
        }
      } else {
        if (map.hasLayer(leafLayer)) {
          try {
            leafLayer.eachLayer((l: any) => {
              l.closeTooltip?.();
              l.closePopup?.();
            });
            map.removeLayer(leafLayer);
          } catch (e) {}
        }
      }
    });

    // Fit map bounds to loaded layers only when they are first added
    const visibleLayers = Object.values(geojsonLayersRef.current);
    const newLayerIds = loadedGeoJSONs.filter(g => g.visible && !fittedLayersRef.current.includes(g.id)).map(g => g.id);
    
    if (newLayerIds.length > 0 && visibleLayers.length > 0) {
      try {
        const newLayers = newLayerIds.map(id => geojsonLayersRef.current[id]).filter(Boolean);
        if (newLayers.length > 0) {
          const group = L.featureGroup(newLayers as L.Layer[]);
          map.fitBounds(group.getBounds(), { padding: [30, 30] });
        }
        fittedLayersRef.current = [...fittedLayersRef.current, ...newLayerIds];
      } catch (err) {
        // Safe check for geometry issues
      }
    }
  }, [loadedGeoJSONs, activeProjectId]);

  // Update styles and auto-zoom when selectedRecord changes
  useEffect(() => {
    if (!mapRef.current || !(mapRef.current as any)._mapPane) return;
    let isCancelled = false;
    let centered = false;

    try {
      mapRef.current.stop();
    } catch {}

    let matchedGeomAreaSum = 0;

    Object.keys(geojsonLayersRef.current).forEach(key => {
      const geojsonLayer = geojsonLayersRef.current[key];
      const layerObj = loadedGeoJSONs.find(l => l.id === key);
      if (!geojsonLayer || !layerObj) return;

      geojsonLayer.eachLayer((subLayer: any) => {
        if (!subLayer.feature) return;

        let isHighlighted = false;
        if (selectedRecord && layerObj.type !== 'tower') {
          const featProps = subLayer.feature.properties || {};
          if (checkRecordMatch(featProps, selectedRecord, layerObj)) {
            isHighlighted = true;
            matchedGeomAreaSum += calculateGeometryArea(subLayer.feature);

            if (!centered && mapRef.current && (mapRef.current as any)._mapPane) {
              try {
                if (typeof subLayer.getBounds === 'function') {
                  const bounds = subLayer.getBounds();
                  if (bounds && bounds.isValid()) {
                    mapRef.current.flyToBounds(bounds, { padding: [60, 60], maxZoom: 19, duration: 0.6 });
                    centered = true;
                    const center = bounds.getCenter();
                    setSelectedCoordinates({ lat: Number(center.lat.toFixed(6)), lng: Number(center.lng.toFixed(6)) });
                  }
                } else if (typeof subLayer.getLatLng === 'function') {
                  mapRef.current.flyTo(subLayer.getLatLng(), 19, { duration: 0.6 });
                  centered = true;
                  const latlng = subLayer.getLatLng();
                  setSelectedCoordinates({ lat: Number(latlng.lat.toFixed(6)), lng: Number(latlng.lng.toFixed(6)) });
                }
              } catch (e) {}
            }
          }
        }

        if (typeof subLayer.setStyle === 'function') {
          try {
            subLayer.setStyle(getFeatureStyle(layerObj.type, isHighlighted));
            if (isHighlighted) {
              if (typeof subLayer.bringToFront === 'function') {
                subLayer.bringToFront();
              }
            } else {
              if (typeof subLayer.closeTooltip === 'function') {
                try { subLayer.closeTooltip(); } catch (e) {}
              }
            }
          } catch (e) {}
        }
      });
    });

    if (selectedRecord) {
      const isBk = isBangkinangProjectName(activeProjectName);
      setSelectedGeomArea(
        matchedGeomAreaSum > 0
          ? (isBk ? Math.round(matchedGeomAreaSum * 100) / 100 : Math.round(matchedGeomAreaSum))
          : null
      );
    }

    // Fallback: search-based coordinate fetching from Nominatim if no GeoJSON match is loaded
    if (!centered && mapRef.current && (mapRef.current as any)._mapPane && selectedRecord) {
      const queryStr = `${selectedRecord.DESA || ''}, Kecamatan ${selectedRecord.KECAMATAN || ''}, Jawa Tengah, Indonesia`;
      fetch(`https://nominatim.openstreetmap.org/search?format=json&q=${encodeURIComponent(queryStr)}`)
        .then(res => res.json())
        .then(data => {
          if (isCancelled) return;
          if (data && data[0] && mapRef.current && (mapRef.current as any)._mapPane) {
            const lat = parseFloat(data[0].lat);
            const lon = parseFloat(data[0].lon);
            mapRef.current.flyTo([lat, lon], 16, { duration: 0.6 });
            setSelectedCoordinates({ lat: Number(lat.toFixed(6)), lng: Number(lon.toFixed(6)) });
          }
        })
        .catch(() => {});
    }

    return () => {
      isCancelled = true;
    };
  }, [selectedRecord, loadedGeoJSONs, activeProjectName]);

  // Center on map helper
  const handleSelectRecord = (record: LandRecord) => {
    setSelectedRecord(record);
    setSelectedFeatureProps(null);
  };

  // Direct GeoJSON local upload handling via client-side FileReader
  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>, type: 'bidang' | 'jalur' | 'tower') => {
    const file = e.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = (event) => {
      try {
        const json = JSON.parse(event.target?.result as string);
        const nameClean = file.name.replace(/\.[^/.]+$/, ""); // strip extension
        handleAddGeoJSON(json, `${nameClean} (${type.toUpperCase()})`, type);
      } catch (err) {
        alert('File format salah! Pastikan mengunggah file .geojson yang valid.');
      }
    };
    reader.readAsText(file);
    // Clear input
    e.target.value = '';
  };

  return (
    <div className="space-y-6" id="interactive_gis_map_root">
      
      {/* Top Header Row */}
      <div className="glass-card p-6 rounded-2xl shadow-xl space-y-4">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold text-white tracking-tight flex items-center gap-2 font-sans">
              <MapIcon className="w-6 h-6 text-amber-400" />
              Sistem Informasi Geografis &amp; Peta Spasial (GIS)
            </h1>
            <p className="text-slate-300 text-sm mt-1 font-sans">
              Visualisasi bidang tanah jalur transmisi, tapak tower, koridor bebas hambatan (ROW), dan data kepemilikan.
            </p>
          </div>

          {/* Basemap Toggle Buttons & Full Page Trigger */}
          <div className="flex flex-wrap items-center gap-2 self-start md:self-center">
            <div className="flex items-center gap-1.5 bg-slate-900/60 p-1 rounded-xl border border-white/10">
              <button
                onClick={() => setBasemap('google')}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5 transition-all cursor-pointer ${
                  basemap === 'google'
                    ? 'bg-amber-500 text-slate-950 font-bold shadow-md'
                    : 'text-slate-400 hover:text-white'
                }`}
                title="Google Satellite Hybrid (Mendukung Zoom Sangat Detail)"
              >
                <Globe className="w-3.5 h-3.5 text-emerald-400" />
                Satelit Google
              </button>
              <button
                onClick={() => setBasemap('satelit')}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5 transition-all cursor-pointer ${
                  basemap === 'satelit'
                    ? 'bg-amber-500 text-slate-950 font-bold shadow-md'
                    : 'text-slate-400 hover:text-white'
                }`}
                title="Esri World Imagery"
              >
                <Globe className="w-3.5 h-3.5" />
                Satelit Esri
              </button>
              <button
                onClick={() => setBasemap('osm')}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5 transition-all cursor-pointer ${
                  basemap === 'osm'
                    ? 'bg-amber-500 text-slate-950 font-bold shadow-md'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                <Radio className="w-3.5 h-3.5" />
                Vektor OSM
              </button>
            </div>

            <button
              type="button"
              onClick={() => setIsFullPage(true)}
              className="px-3.5 py-2 rounded-xl bg-sky-600 hover:bg-sky-500 text-white text-xs font-bold flex items-center gap-1.5 shadow-md shadow-sky-600/25 border border-sky-400/40 transition-all cursor-pointer"
              title="Tampilkan Peta Spasial dalam mode Layar Penuh (Full Page)"
            >
              <Maximize2 className="w-3.5 h-3.5" />
              <span>Layar Penuh</span>
            </button>
          </div>
        </div>

        {/* Foto Udara / Drone (COG Google Drive) Bar — otomatis tampil bila jalur ini sudah terhubung COG di Edit ID */}
        {cogConfig?.fileId && (
          <div className="pt-3 border-t border-white/10 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                onClick={() => setCogEnabled((prev) => !prev)}
                className={`px-3 py-1.5 rounded-xl text-xs font-bold flex items-center gap-1.5 border transition cursor-pointer ${
                  cogEnabled
                    ? 'bg-sky-600/25 text-sky-200 border-sky-400/50 hover:bg-sky-600/35'
                    : 'bg-slate-800/80 text-slate-400 border-slate-700 hover:text-white'
                }`}
              >
                <ImageIcon className="w-3.5 h-3.5 text-sky-400" />
                {cogEnabled ? <Eye className="w-3.5 h-3.5 text-emerald-400" /> : <EyeOff className="w-3.5 h-3.5" />}
                <span>Foto Udara (COG): {cogEnabled ? 'ON' : 'OFF'}</span>
              </button>

              {cogEnabled && (
                <div className="flex items-center gap-2 bg-slate-900/80 border border-white/10 rounded-xl px-3 py-1.5">
                  <span className="text-[10px] font-bold text-slate-400">Opasitas:</span>
                  <input
                    type="range"
                    min={10}
                    max={100}
                    step={5}
                    value={Math.round(cogOpacity * 100)}
                    onChange={(e) => setCogOpacity(Number(e.target.value) / 100)}
                    className="w-24 accent-sky-400 cursor-pointer"
                  />
                  <span className="text-[10px] font-mono font-bold text-sky-300 w-8 text-right">
                    {Math.round(cogOpacity * 100)}%
                  </span>
                </div>
              )}

              {cogEnabled && cogMeta?.boundsLatLng?.isValid() && (
                <button
                  type="button"
                  onClick={handleZoomToCog}
                  className="px-3 py-1.5 bg-slate-800 hover:bg-slate-700 text-amber-300 border border-amber-500/30 rounded-xl text-xs font-bold flex items-center gap-1.5 transition cursor-pointer"
                >
                  <Crosshair className="w-3.5 h-3.5" />
                  <span>Zoom ke Foto Udara</span>
                </button>
              )}
            </div>

            {/* Live Streaming Status & COG Metadata */}
            <div className="flex flex-wrap items-center gap-1.5 text-[10px] font-mono">
              {cogActiveTiles > 0 && (
                <span className="px-2 py-0.5 rounded bg-sky-500/20 text-sky-300 border border-sky-500/30 flex items-center gap-1">
                  <Loader2 className="w-3 h-3 animate-spin" />
                  Streaming {cogActiveTiles} tile...
                </span>
              )}
              {cogMeta && (
                <>
                  {cogMeta.fileName && (
                    <span className="px-2 py-0.5 rounded bg-slate-900 text-slate-200 border border-white/10 max-w-[210px] truncate" title={cogMeta.fileName}>
                      {cogMeta.fileName}
                      {cogMeta.fileSizeBytes ? ` (${formatCogFileSize(cogMeta.fileSizeBytes)})` : ''}
                    </span>
                  )}
                  <span className="px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                    {cogMeta.crsLabel}
                  </span>
                  <span className="px-2 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30">
                    {cogMeta.authMode === 'API_KEY' ? 'Mode Tamu · API Key' : 'Google OAuth'}
                  </span>
                </>
              )}
              {cogError && (
                <span className="px-2.5 py-1 rounded bg-rose-950/70 text-rose-200 border border-rose-500/40 flex items-center gap-1.5 font-sans text-[11px]">
                  <AlertCircle className="w-3.5 h-3.5 text-rose-400 shrink-0" />
                  <span>{cogError}</span>
                </span>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Peta & Navigasi Spasial */}
      <div className="space-y-6">
        {/* Main Map Split Container */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          
          {/* Left/Middle Column - Map Canvas (takes 2/3 on desktop, or 100% viewport in Full Page mode) */}
          <div className="lg:col-span-2 space-y-4">
            <div
              className={
                isFullPage
                  ? 'fixed inset-0 z-[9999] w-screen h-screen bg-slate-950 flex flex-col overflow-hidden'
                  : 'glass-card rounded-2xl overflow-hidden shadow-2xl border border-white/10 relative'
              }
            >
              {/* Full Page Floating Top Control Bar */}
              {isFullPage && (
                <div className="z-[450] bg-slate-950/95 backdrop-blur-md border-b border-white/10 px-4 py-2.5 flex flex-wrap items-center justify-between gap-2.5 shrink-0">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <div className="w-8 h-8 rounded-lg bg-amber-500/20 border border-amber-500/30 text-amber-400 flex items-center justify-center shrink-0">
                      <MapIcon className="w-4 h-4" />
                    </div>
                    <div className="min-w-0">
                      <div className="text-xs font-black text-white truncate">
                        PETA SPASIAL (GIS) — LAYAR PENUH
                      </div>
                      <div className="text-[10px] text-amber-300 font-mono truncate">
                        {activeProjectName || 'Jalur Transmisi'}
                      </div>
                    </div>
                  </div>

                  {/* Quick Basemap, COG & GeoJSON Layer Toggles inside Full Page */}
                  <div className="flex flex-wrap items-center gap-2">
                    <div className="flex items-center gap-1 bg-slate-900 p-1 rounded-xl border border-white/10">
                      <button
                        type="button"
                        onClick={() => setBasemap('google')}
                        className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition cursor-pointer ${
                          basemap === 'google' ? 'bg-amber-500 text-slate-950' : 'text-slate-400 hover:text-white'
                        }`}
                      >
                        Google
                      </button>
                      <button
                        type="button"
                        onClick={() => setBasemap('satelit')}
                        className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition cursor-pointer ${
                          basemap === 'satelit' ? 'bg-amber-500 text-slate-950' : 'text-slate-400 hover:text-white'
                        }`}
                      >
                        Esri
                      </button>
                      <button
                        type="button"
                        onClick={() => setBasemap('osm')}
                        className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition cursor-pointer ${
                          basemap === 'osm' ? 'bg-amber-500 text-slate-950' : 'text-slate-400 hover:text-white'
                        }`}
                      >
                        OSM
                      </button>
                    </div>

                    {/* Quick Layer Toggles */}
                    {loadedGeoJSONs.map((g) => {
                      const isTapakLn = isLineTapakTowerLayer(g);
                      return (
                        <button
                          key={g.id}
                          type="button"
                          onClick={() => handleToggleVisibility(g.id)}
                          className={`px-2.5 py-1 rounded-xl text-[10px] font-bold border transition cursor-pointer flex items-center gap-1 ${
                            g.visible
                              ? g.type === 'tower'
                                ? 'bg-red-500/20 text-red-200 border-red-500/40'
                                : isTapakLn
                                ? 'bg-rose-500/20 text-rose-200 border-rose-500/40'
                                : g.type === 'jalur'
                                ? 'bg-orange-500/20 text-orange-300 border-orange-500/40'
                                : 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
                              : 'bg-slate-900 text-slate-500 border-white/10 line-through'
                          }`}
                          title={`Toggle layer ${g.name}`}
                        >
                          <Layers className="w-3 h-3" />
                          <span>
                            {g.type === 'tower'
                              ? 'Label Tower'
                              : isTapakLn
                              ? 'Tapak Tower ☒'
                              : g.type === 'jalur'
                              ? 'Jalur'
                              : 'Bidang'}
                          </span>
                        </button>
                      );
                    })}

                    {/* COG Toggle & Opacity inside Full Page */}
                    {cogConfig?.fileId && (
                      <div className="flex items-center gap-1.5 bg-slate-900 border border-sky-500/30 rounded-xl px-2 py-1">
                        <button
                          type="button"
                          onClick={() => setCogEnabled((prev) => !prev)}
                          className={`text-[10px] font-bold flex items-center gap-1 cursor-pointer ${
                            cogEnabled ? 'text-sky-300' : 'text-slate-500'
                          }`}
                        >
                          <ImageIcon className="w-3.5 h-3.5" />
                          <span>COG {cogEnabled ? 'ON' : 'OFF'}</span>
                        </button>
                        {cogEnabled && (
                          <>
                            <input
                              type="range"
                              min={10}
                              max={100}
                              step={5}
                              value={Math.round(cogOpacity * 100)}
                              onChange={(e) => setCogOpacity(Number(e.target.value) / 100)}
                              className="w-16 accent-sky-400 cursor-pointer"
                            />
                            {cogMeta?.boundsLatLng?.isValid() && (
                              <button
                                type="button"
                                onClick={handleZoomToCog}
                                className="p-1 text-amber-300 hover:bg-white/10 rounded cursor-pointer"
                                title="Zoom ke Foto Udara"
                              >
                                <Crosshair className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </>
                        )}
                      </div>
                    )}

                    <button
                      type="button"
                      onClick={() => setIsFullPage(false)}
                      className="px-3 py-1.5 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs font-black flex items-center gap-1.5 shadow-md transition cursor-pointer"
                      title="Keluar dari Mode Layar Penuh (Tekan Esc)"
                    >
                      <Minimize2 className="w-3.5 h-3.5" />
                      <span>Keluar (Esc)</span>
                    </button>
                  </div>
                </div>
              )}

              {/* Map Viewport Wrapper */}
              <div className={isFullPage ? 'relative flex-1 w-full min-h-0' : 'relative w-full'}>
                {/* Map Div */}
                <div
                  ref={mapContainerRef}
                  className={isFullPage ? 'w-full h-full bg-slate-950 z-10' : 'w-full h-[550px] bg-slate-950 z-10'}
                  style={isFullPage ? undefined : { minHeight: '500px' }}
                />

                {/* Quick Floating Full Page / Minimize Button directly on Map Canvas (bottom-right, clear of Legenda at bottom-left) */}
                {!isFullPage ? (
                  <button
                    type="button"
                    onClick={() => setIsFullPage(true)}
                    className="absolute bottom-4 right-4 z-[400] px-3 py-2 rounded-xl bg-slate-900/90 hover:bg-sky-600 text-white text-xs font-bold border border-white/20 shadow-xl backdrop-blur-md flex items-center gap-1.5 transition-all cursor-pointer"
                    title="Buka Peta dalam Layar Penuh (Full Page)"
                  >
                    <Maximize2 className="w-3.5 h-3.5 text-sky-300" />
                    <span>Layar Penuh</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => setIsFullPage(false)}
                    className="absolute bottom-5 right-5 z-[500] px-4 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs font-black border border-rose-300/40 shadow-2xl flex items-center gap-2 transition-all cursor-pointer"
                    title="Kecilkan / Keluar dari Layar Penuh (Tekan Esc)"
                  >
                    <Minimize2 className="w-4 h-4" />
                    <span>Minimize Peta (Esc)</span>
                  </button>
                )}

                {/* Floating Quick Action Card: Menuju Lokasi via Google Maps (Tab Baru) */}
                {(selectedRecord || selectedFeatureProps || selectedCoordinates) && (
                  <div className="absolute top-4 right-4 z-[400] glass-card-dark p-3 rounded-2xl shadow-2xl border border-amber-500/40 space-y-2.5 max-w-[280px] sm:max-w-xs animate-fadeIn backdrop-blur-md">
                  <div className="flex items-center justify-between gap-2 border-b border-white/10 pb-1.5">
                    <div className="flex items-center gap-1.5 text-xs font-black text-amber-400 min-w-0">
                      <MapPin className="w-3.5 h-3.5 text-amber-400 shrink-0 animate-pulse" />
                      <span className="truncate">
                        {selectedRecord?.CODE 
                          ? `Bidang ${selectedRecord.CODE}` 
                          : (selectedFeatureProps?.NOBID ? `Bidang No. ${selectedFeatureProps.NOBID}` : 'Bidang Terpilih')}
                      </span>
                    </div>
                    <button 
                      type="button" 
                      onClick={() => { 
                        setSelectedRecord(null); 
                        setSelectedFeatureProps(null); 
                        setSelectedCoordinates(null);
                        setSelectedGeomArea(null);
                      }}
                      className="text-slate-400 hover:text-white p-0.5 rounded-md hover:bg-white/10 transition-colors cursor-pointer"
                      title="Tutup Pilihan"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  
                  <div className="text-[11px] text-slate-300 space-y-0.5">
                    <p className="font-bold truncate text-white">
                      {selectedRecord?.NAMA || selectedFeatureProps?.NAMA || selectedFeatureProps?.PEMILIK || 'Pemilik Terpilih'}
                    </p>
                    <p className="text-[10px] text-slate-400 truncate">
                      Desa {selectedRecord?.DESA || selectedFeatureProps?.DESA || '-'} &bull; Span {selectedRecord?.SPAN || selectedFeatureProps?.SPAN || '-'}
                    </p>
                    {selectedGeomArea !== null && (
                      <p className="text-[10px] text-amber-300 font-semibold">
                        Luas Polygon: {isBangkinangProjectName(activeProjectName)
                          ? selectedGeomArea.toFixed(2)
                          : selectedGeomArea.toLocaleString('id-ID', { maximumFractionDigits: 0 })} m²
                      </p>
                    )}
                    {selectedCoordinates && (
                      <p className="text-[10px] font-mono text-emerald-400 font-semibold pt-0.5 flex items-center gap-1">
                        <span>📍</span>
                        <span>{selectedCoordinates.lat.toFixed(6)}, {selectedCoordinates.lng.toFixed(6)}</span>
                      </p>
                    )}
                  </div>

                  {/* Tombol Khusus Menuju Lokasi Google Maps */}
                  {googleMapsUrl && (
                    <a
                      href={googleMapsUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="w-full flex items-center justify-center gap-2 bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs py-2 px-3 rounded-xl shadow-md shadow-emerald-600/30 transition-all cursor-pointer active:scale-95 text-center"
                      title="Buka titik pin bidang ini di Google Maps (Buka Tab Baru)"
                    >
                      <Navigation className="w-3.5 h-3.5 shrink-0" />
                      <span>Buka di Google Maps</span>
                      <ExternalLink className="w-3 h-3 shrink-0 opacity-80" />
                    </a>
                  )}
                </div>
              )}

              {/* Float Legend/Overlay on the bottom-left */}
              <div className="absolute bottom-4 left-4 z-[400] glass-card-dark p-3.5 rounded-xl shadow-lg border border-white/10 space-y-2 max-w-xs text-xs">
                <h3 className="font-bold text-white mb-1">Legenda Peta</h3>
                <div className="flex items-center gap-2">
                  <span className="w-4 h-4 bg-emerald-500/30 border border-emerald-400 rounded"></span>
                  <span className="text-slate-300">Bidang Tanah (Normal)</span>
                </div>
                <div className="flex items-center gap-2">
                  <span className="w-4 h-4 bg-blue-500/50 border border-blue-400 rounded animate-pulse"></span>
                  <span className="text-slate-300">Bidang Terpilih</span>
                </div>
                {hasLineTapakTower ? (
                  <div className="flex items-center gap-2">
                    <span className="w-4 h-4 border-2 border-red-500 flex items-center justify-center text-[9px] font-black text-red-400 leading-none">✕</span>
                    <span className="text-slate-300">Tapak Tower (Line ☒)</span>
                  </div>
                ) : (
                  <div className="flex items-center gap-2">
                    <span className="w-4 h-0.5 border-t-2 border-dashed border-orange-500 block"></span>
                    <span className="text-slate-300">Jalur Transmisi ROW</span>
                  </div>
                )}
                <div className="flex items-center gap-2">
                  <span className="px-1 py-0.5 bg-red-600 text-white font-mono text-[8px] font-black rounded border border-white/80 leading-none">T.1</span>
                  <span className="text-slate-300">Label Nomor Tower</span>
                </div>
              </div>
              </div>
            </div>
          </div>

          {/* Right Column - Map Sidebar with Navigator Bidang (takes 1/3 on desktop) */}
          <div className="lg:col-span-1">
            {/* Quick Search & Navigator List */}
            <div className="glass-card p-5 rounded-2xl shadow-xl border border-white/10 space-y-4 flex flex-col h-[550px]">
              <h2 className="text-base font-bold text-white flex items-center justify-between">
                <span className="flex items-center gap-2">
                  <Search className="w-5 h-5 text-amber-400" />
                  Navigator Bidang
                </span>
                <span className="text-slate-400 font-mono text-xs">({filteredRecords.length})</span>
              </h2>

              {/* Filters */}
              <div className="space-y-2">
                <div className="relative">
                  <Search className="absolute left-3 top-2.5 w-4 h-4 text-slate-400" />
                  <input
                    type="text"
                    placeholder="Cari Pemilik, No Bidang, Span..."
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    className="w-full pl-9 pr-4 py-1.5 bg-slate-950 border border-white/10 text-white placeholder-slate-500 rounded-xl text-xs focus:outline-none focus:border-amber-500 focus:ring-1 focus:ring-amber-500"
                  />
                </div>

                <select
                  value={selectedDesa}
                  onChange={(e) => setSelectedDesa(e.target.value)}
                  className="w-full px-3 py-1.5 bg-slate-950 border border-white/10 text-slate-200 rounded-xl text-xs focus:outline-none focus:border-amber-500"
                >
                  {desas.map((d) => (
                    <option key={d} value={d}>
                      {d === 'ALL' ? 'Semua Desa' : `Desa ${d}`}
                    </option>
                  ))}
                </select>
              </div>

              {/* List */}
              <div className="flex-1 overflow-y-auto scrollbar-thin space-y-1.5 pr-1">
                {filteredRecords.length === 0 ? (
                  <div className="py-8 text-center text-slate-600 text-xs">
                    Tidak ditemukan data bidang
                  </div>
                ) : (
                  filteredRecords.map((r, i) => (
                    <button
                      key={r.ID_UNIK || i}
                      onClick={() => handleSelectRecord(r)}
                      className={`w-full text-left p-2 rounded-xl text-xs flex items-center justify-between border transition-all cursor-pointer ${
                        selectedRecord?.ID_UNIK === r.ID_UNIK
                          ? 'bg-amber-500/20 border-amber-500 text-white'
                          : 'bg-white/2.5 hover:bg-white/5 border-transparent text-slate-300'
                      }`}
                    >
                      <div className="overflow-hidden mr-2">
                        <p className="font-bold truncate">{r.NAMA || 'Tanpa Nama'}</p>
                        <p className="text-[10px] text-slate-400 mt-0.5 truncate">
                          Desa {r.DESA} &bull; Span {r.SPAN} &bull; No. {r.NOBID}
                        </p>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        {selectedRecord?.ID_UNIK === r.ID_UNIK && googleMapsUrl && (
                          <a
                            href={googleMapsUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            onClick={(e) => e.stopPropagation()}
                            className="p-1.5 bg-emerald-600 hover:bg-emerald-500 text-white rounded-lg transition-all shadow-sm active:scale-95"
                            title="Buka titik koordinat bidang ini di Google Maps (Tab Baru)"
                          >
                            <Navigation className="w-3 h-3" />
                          </a>
                        )}
                        <ChevronRight className={`w-4 h-4 shrink-0 transition-transform ${
                          selectedRecord?.ID_UNIK === r.ID_UNIK ? 'rotate-90 text-amber-300' : 'text-slate-500'
                        }`} />
                      </div>
                    </button>
                  ))
                )}
              </div>
            </div>
          </div>

        </div>

        {/* Detailed Inspector Card (Full Width below map & navigator) */}
        <div className="glass-card p-6 rounded-2xl shadow-xl border border-white/10 space-y-4">
          <h2 className="text-base font-bold text-white flex items-center gap-2 border-b border-white/10 pb-2.5">
            <Info className="w-5 h-5 text-amber-400" />
            Inspektur Detail Bidang
          </h2>

          {selectedRecord ? (
            <div className="grid grid-cols-1 md:grid-cols-3 gap-6 animate-fadeIn">
              {/* Col 1: Header Info & Mini details */}
              <div className="space-y-4">
                <div className="p-4 bg-amber-500/10 border border-amber-500/20 rounded-xl space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[10px] font-mono text-amber-300 font-bold bg-amber-500/15 px-2 py-0.5 rounded-full">
                      CODE: {selectedRecord.CODE || '-'}
                    </span>
                    
                    <span className={`text-[10px] font-semibold px-2 py-0.5 rounded-full flex items-center gap-1 ${
                      selectedRecord.QC_STATUS === 'APPROVED' 
                        ? 'bg-emerald-500/10 text-emerald-300 border border-emerald-500/25' 
                        : selectedRecord.QC_STATUS === 'REJECTED'
                        ? 'bg-rose-500/10 text-rose-300 border border-rose-500/25'
                        : 'bg-amber-500/10 text-amber-300 border border-amber-500/25'
                    }`}>
                      {selectedRecord.QC_STATUS === 'APPROVED' && <CheckCircle2 className="w-3 h-3 text-emerald-400" />}
                      {selectedRecord.QC_STATUS === 'REJECTED' && <XCircle className="w-3 h-3 text-rose-400" />}
                      {(!selectedRecord.QC_STATUS || selectedRecord.QC_STATUS === 'PENDING') && <Clock className="w-3 h-3 text-amber-400" />}
                      {selectedRecord.QC_STATUS || 'PENDING'}
                    </span>
                  </div>
                  <h3 className="font-bold text-lg text-white font-sans mt-1">
                    {selectedRecord.NAMA || 'Nama Pemilik Tidak Ada'}
                  </h3>
                  <p className="text-xs text-slate-300">
                    Desa {selectedRecord.DESA} &bull; Span {selectedRecord.SPAN} &bull; Bidang No. {selectedRecord.NOBID}
                  </p>

                  {/* Google Maps Pin & Rute Navigasi Action */}
                  {googleMapsUrl && (
                    <div className="pt-2 border-t border-white/10 flex flex-col gap-1.5">
                      <a
                        href={googleMapsUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="w-full flex items-center justify-center gap-2 bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs py-2 px-3 rounded-xl shadow-md shadow-emerald-600/25 transition-all cursor-pointer active:scale-95 text-center"
                        title="Buka titik bidang ini di Google Maps (Buka Tab Baru)"
                      >
                        <Navigation className="w-3.5 h-3.5 shrink-0" />
                        <span>Buka di Google Maps</span>
                        <ExternalLink className="w-3 h-3 shrink-0 opacity-80" />
                      </a>
                      {selectedCoordinates && (
                        <span className="text-[10px] font-mono text-emerald-400/80 text-center">
                          Koordinat: {selectedCoordinates.lat.toFixed(6)}, {selectedCoordinates.lng.toFixed(6)}
                        </span>
                      )}
                    </div>
                  )}

                  {role === 'ADMIN' && (
                    <div className="pt-2 border-t border-white/10 flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setRecordToDelete(selectedRecord)}
                        className="px-3 py-1.5 bg-rose-600/20 hover:bg-rose-600 text-rose-300 hover:text-white rounded-lg text-xs font-bold border border-rose-500/30 flex items-center gap-1.5 transition-all cursor-pointer shadow-sm"
                        title="Hapus bidang ini dari database (Khusus Admin)"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>Hapus Bidang (Admin)</span>
                      </button>
                    </div>
                  )}
                </div>

                <div className="p-3.5 bg-white/2.5 rounded-xl border border-white/5 space-y-2.5">
                  <div className="flex justify-between text-xs text-slate-400">
                    <span>Bangunan Terdata:</span>
                    <span className="text-white font-bold font-mono">
                      {selectedRecord.buildings?.filter(b => b.luas).length || 0} Unit
                    </span>
                  </div>
                  <div className="flex justify-between text-xs text-slate-400">
                    <span>Tanaman Produktif:</span>
                    <span className="text-white font-bold font-mono">
                      {selectedRecord.plants?.filter(p => p.jenis).length || 0} Jenis
                    </span>
                  </div>
                </div>
              </div>

              {/* Col 2: Information Grid */}
              <div className="space-y-3">
                <h4 className="text-xs font-bold text-slate-300 tracking-wider uppercase mb-1.5">Metrik Lahan</h4>
                <div className="grid grid-cols-2 gap-3.5 text-xs">
                  <div className="bg-white/5 p-3 rounded-xl border border-white/5">
                    <p className="text-slate-400 text-[10px] uppercase tracking-wider">Luas Lahan</p>
                    <p className="font-bold text-white mt-1 text-sm">{parseFloat(selectedRecord.LUAS || '0').toLocaleString('id-ID')} m²</p>
                  </div>
                  <div className="bg-white/5 p-3 rounded-xl border border-white/5">
                    <p className="text-slate-400 text-[10px] uppercase tracking-wider">Penutup Lahan</p>
                    <p className="font-bold text-white mt-1 text-sm truncate" title={selectedRecord.PENUTUP_LAHAN}>{selectedRecord.PENUTUP_LAHAN || 'SAWAH'}</p>
                  </div>
                  <div className="bg-white/5 p-3 rounded-xl border border-white/5">
                    <p className="text-slate-400 text-[10px] uppercase tracking-wider">Pemberkasan</p>
                    <p className="font-semibold text-white mt-1 text-sm">{selectedRecord.PROGRES_PEMBERKASAN || 'BELUM'}</p>
                  </div>
                  <div className="bg-white/5 p-3 rounded-xl border border-white/5">
                    <p className="text-slate-400 text-[10px] uppercase tracking-wider">Trabas Upload</p>
                    <p className="font-semibold text-white mt-1 text-sm">{selectedRecord.PROGRES_UPLOAD_TRABAS || 'BELUM'}</p>
                  </div>
                </div>
              </div>

              {/* Col 3: Document Links Section */}
              <div className="space-y-3">
                <h4 className="text-xs font-bold text-slate-300 tracking-wider uppercase mb-1.5">Berkas Dokumen Pendukung</h4>
                <div className="grid grid-cols-2 gap-2.5 text-[11px]">
                  {selectedRecord.LINK_KTP ? (
                    <a href={selectedRecord.LINK_KTP} target="_blank" rel="noopener noreferrer" className="p-3 bg-amber-500/10 hover:bg-amber-500/20 text-amber-300 rounded-xl border border-amber-500/20 flex items-center gap-1.5 transition-all truncate">
                      <FileText className="w-3.5 h-3.5 text-amber-400 shrink-0" /> KTP Pemilik
                    </a>
                  ) : (
                    <span className="p-3 bg-slate-900/40 text-slate-500 rounded-xl border border-white/5 flex items-center gap-1.5 truncate">
                      <FileText className="w-3.5 h-3.5 text-slate-600 shrink-0" /> KTP (Kosong)
                    </span>
                  )}

                  {selectedRecord.LINK_KK ? (
                    <a href={selectedRecord.LINK_KK} target="_blank" rel="noopener noreferrer" className="p-3 bg-amber-500/10 hover:bg-amber-500/20 text-amber-300 rounded-xl border border-amber-500/20 flex items-center gap-1.5 transition-all truncate">
                      <FileText className="w-3.5 h-3.5 text-amber-400 shrink-0" /> KK Pemilik
                    </a>
                  ) : (
                    <span className="p-3 bg-slate-900/40 text-slate-500 rounded-xl border border-white/5 flex items-center gap-1.5 truncate">
                      <FileText className="w-3.5 h-3.5 text-slate-600 shrink-0" /> KK (Kosong)
                    </span>
                  )}

                  {selectedRecord.LINK_ALAS_HAK ? (
                    <a href={selectedRecord.LINK_ALAS_HAK} target="_blank" rel="noopener noreferrer" className="p-3 bg-amber-500/10 hover:bg-amber-500/20 text-amber-300 rounded-xl border border-amber-500/20 flex items-center gap-1.5 transition-all truncate">
                      <FileText className="w-3.5 h-3.5 text-amber-400 shrink-0" /> Alas Hak
                    </a>
                  ) : (
                    <span className="p-3 bg-slate-900/40 text-slate-500 rounded-xl border border-white/5 flex items-center gap-1.5 truncate">
                      <FileText className="w-3.5 h-3.5 text-slate-600 shrink-0" /> Alas Hak (Kosong)
                    </span>
                  )}

                  {selectedRecord.LINK_DOKUMENTASI_BIDANG ? (
                    <a href={selectedRecord.LINK_DOKUMENTASI_BIDANG} target="_blank" rel="noopener noreferrer" className="p-3 bg-amber-500/10 hover:bg-amber-500/20 text-amber-300 rounded-xl border border-amber-500/20 flex items-center gap-1.5 transition-all truncate">
                      <FileText className="w-3.5 h-3.5 text-amber-400 shrink-0" /> Foto Bidang
                    </a>
                  ) : (
                    <span className="p-3 bg-slate-900/40 text-slate-500 rounded-xl border border-white/5 flex items-center gap-1.5 truncate">
                      <FileText className="w-3.5 h-3.5 text-slate-600 shrink-0" /> Foto Bidang (Kosong)
                    </span>
                  )}
                </div>
              </div>
            </div>
          ) : selectedFeatureProps ? (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6 animate-fadeIn">
              <div className="p-4 bg-slate-850 border border-white/10 rounded-xl space-y-2">
                <h3 className="font-bold text-sm text-amber-300">
                  Poligon Peta Terpilih (Belum Tercatat)
                </h3>
                <p className="text-xs text-slate-400">
                  Poligon di klik tidak mempunyai baris data yang cocok dengan kode/nobid di database saat ini.
                </p>
              </div>
              
              <div className="bg-white/5 p-4 rounded-xl border border-white/5 space-y-2 text-xs">
                <p className="font-bold text-slate-300 uppercase tracking-wider text-[10px]">Properties Atribut:</p>
                <pre className="font-mono text-[10px] text-amber-200 overflow-x-auto max-h-40 scrollbar-thin whitespace-pre-wrap">
                  {JSON.stringify(selectedFeatureProps, null, 2)}
                </pre>
              </div>
            </div>
          ) : (
            <div className="py-8 text-center text-slate-500 text-xs flex flex-col items-center justify-center space-y-2">
              <MapPin className="w-8 h-8 text-slate-600 animate-bounce" />
              <p className="font-semibold text-slate-400">Belum ada bidang yang dipilih.</p>
              <p className="text-[11px] text-slate-600 max-w-md">Klik poligon bidang di peta atau pilih baris data dari panel Navigator Bidang di samping peta untuk melihat rincian.</p>
            </div>
          )}
        </div>
      </div>

      {/* Modal Hapus Bidang untuk Admin */}
      {recordToDelete && (
        <DeleteParcelModal
          isOpen={!!recordToDelete}
          onClose={() => setRecordToDelete(null)}
          targetRecord={recordToDelete}
          allRecords={records}
          onConfirmDelete={async (_updatedRecords, _logMsg, adjustNextParcels) => {
            const target = recordToDelete;
            if (onDeleteRecord) {
              await onDeleteRecord(target, adjustNextParcels);
            }
            setRecordToDelete(null);
            setSelectedRecord(null);
          }}
        />
      )}
    </div>
  );
}
