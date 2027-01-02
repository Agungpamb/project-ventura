# -*- coding: utf-8 -*-
"""
ArcGIS Pro Python Toolbox (.pyt)
Konversi langsung file AutoCAD (.dwg / .dxf) menjadi GeoJSON siap upload ke Web GIS Editor (Project Ventura).

Pembaruan v3:
  - Geometri 100% apa adanya sesuai DWG asli (TANPA Densify / penambahan vertex sintetis).
  - Ekstraksi metadata Anotasi lengkap: Text, TxtMemo, Layer, Angle (rotasi), Height (tinggi teks meter),
    Color, ScaleX, HorizAlign, VertAlign — plus fallback hitung tinggi teks native bila field Height kosong.
  - Presisi koordinat 8 desimal WGS84 (~1 mm) atau 3 desimal projected meter.
"""

import json
import os
import uuid
import arcpy


class Toolbox(object):
    def __init__(self):
        self.label = "Ventura DWG to GeoJSON Tools"
        self.alias = "ventura_dwg_tools"
        self.tools = [DwgToGeoJsonTool]


class DwgToGeoJsonTool(object):
    def __init__(self):
        self.label = "1. Convert DWG ke GeoJSON (Garis & Anotasi Web GIS)"
        self.description = (
            "Mengonversi file AutoCAD (.dwg/.dxf) langsung ke GeoJSON (UTF-8) "
            "berisi garis pemotong dan teks anotasi pemilik untuk menu Editor & Split Peta."
        )
        self.canRunInBackground = False

    def getParameterInfo(self):
        p_dwg = arcpy.Parameter(
            displayName="File Input AutoCAD (.dwg / .dxf)",
            name="in_dwg",
            datatype="DEFile",
            parameterType="Required",
            direction="Input",
        )
        p_dwg.filter.list = ["dwg", "dxf"]

        p_out = arcpy.Parameter(
            displayName="File Output GeoJSON (.geojson)",
            name="out_geojson",
            datatype="DEFile",
            parameterType="Required",
            direction="Output",
        )
        p_out.filter.list = ["geojson", "json"]

        p_in_sr = arcpy.Parameter(
            displayName="Sistem Koordinat Asal DWG (Jika DWG belum punya PRJ - Default EPSG:23867)",
            name="input_sr",
            datatype="GPSpatialReference",
            parameterType="Optional",
            direction="Input",
        )
        try:
            p_in_sr.value = arcpy.SpatialReference(23867)
        except Exception:
            pass

        p_mode = arcpy.Parameter(
            displayName="Mode Output GeoJSON",
            name="export_mode",
            datatype="GPString",
            parameterType="Required",
            direction="Input",
        )
        p_mode.filter.type = "ValueList"
        p_mode.filter.list = [
            "Gabungan (Garis + Anotasi dalam 1 File)",
            "Terpisah Otomatis (_garis.geojson & _anotasi.geojson)",
            "Hanya Garis (Polyline + Polygon Boundary)",
            "Hanya Anotasi Teks (Point Pemilik)",
        ]
        p_mode.value = "Gabungan (Garis + Anotasi dalam 1 File)"

        p_layers = arcpy.Parameter(
            displayName="Filter Nama Layer CAD (Opsional, pisahkan koma. Kosong = Semua Layer)",
            name="layer_filter",
            datatype="GPString",
            parameterType="Optional",
            direction="Input",
        )

        p_pts = arcpy.Parameter(
            displayName="Sertakan Sub-Layer Point CAD (mis. Titik Tower / Simbol)",
            name="include_points",
            datatype="GPBoolean",
            parameterType="Optional",
            direction="Input",
        )
        p_pts.value = False

        p_wgs = arcpy.Parameter(
            displayName="Reproject Output ke WGS84 (EPSG:4326 - Standar Web)",
            name="output_wgs84",
            datatype="GPBoolean",
            parameterType="Optional",
            direction="Input",
        )
        p_wgs.value = True

        return [p_dwg, p_out, p_in_sr, p_mode, p_layers, p_pts, p_wgs]

    def isLicensed(self):
        return True

    def updateParameters(self, parameters):
        dwg_path = parameters[0].valueAsText
        if dwg_path and not parameters[1].altered:
            base, _ = os.path.splitext(dwg_path)
            parameters[1].value = base + ".geojson"

    def updateMessages(self, parameters):
        return

    @staticmethod
    def _clean_prop_val(val):
        if val is None:
            return None
        if isinstance(val, (int, float, bool)):
            return val
        s = str(val).strip()
        return s if s != "" else None

    @staticmethod
    def _round_coord(x, y, is_wgs84):
        digits = 8 if is_wgs84 else 4
        return [round(float(x), digits), round(float(y), digits)]

    @classmethod
    def _geom_to_geojson(cls, geom, is_wgs84, force_point=False):
        if geom is None:
            return None

        if force_point or geom.type == "point":
            try:
                pt = geom.trueCentroid if geom.type != "point" else geom.firstPoint
                if pt is None:
                    return None
                return {
                    "type": "Point",
                    "coordinates": cls._round_coord(pt.X, pt.Y, is_wgs84),
                }
            except Exception:
                return None

        # Prefer __geo_interface__ in ArcGIS Pro (handles multi-parts, rings, & densified curves)
        if hasattr(geom, "__geo_interface__"):
            try:
                gi = geom.__geo_interface__
                if gi and gi.get("type") and gi.get("coordinates"):
                    def clean_coords(c):
                        if not isinstance(c, (list, tuple)):
                            return c
                        if len(c) >= 2 and isinstance(c[0], (int, float)) and isinstance(c[1], (int, float)):
                            return cls._round_coord(c[0], c[1], is_wgs84)
                        return [clean_coords(item) for item in c]
                    return {
                        "type": gi["type"],
                        "coordinates": clean_coords(gi["coordinates"]),
                    }
            except Exception:
                pass

        if geom.type == "polyline":
            parts_coords = []
            for idx in range(geom.partCount):
                arr = geom.getPart(idx)
                ring = []
                for pnt in arr:
                    if pnt is not None:
                        ring.append(cls._round_coord(pnt.X, pnt.Y, is_wgs84))
                if len(ring) >= 2:
                    parts_coords.append(ring)
            if not parts_coords:
                return None
            if len(parts_coords) == 1:
                return {"type": "LineString", "coordinates": parts_coords[0]}
            return {"type": "MultiLineString", "coordinates": parts_coords}

        if geom.type == "polygon":
            polys = []
            for idx in range(geom.partCount):
                arr = geom.getPart(idx)
                rings = []
                cur_ring = []
                for pnt in arr:
                    if pnt is None:
                        if len(cur_ring) >= 4:
                            rings.append(cur_ring)
                        cur_ring = []
                    else:
                        cur_ring.append(cls._round_coord(pnt.X, pnt.Y, is_wgs84))
                if len(cur_ring) >= 4:
                    rings.append(cur_ring)
                if rings:
                    polys.append(rings)
            if not polys:
                return None
            if len(polys) == 1:
                return {"type": "Polygon", "coordinates": polys[0]}
            return {"type": "MultiPolygon", "coordinates": polys}

        if geom.type == "multipoint":
            pts = []
            for pnt in geom:
                if pnt is not None:
                    pts.append(cls._round_coord(pnt.X, pnt.Y, is_wgs84))
            if not pts:
                return None
            return {"type": "MultiPoint", "coordinates": pts}

        return None

    @classmethod
    def _extract_sublayer(cls, dwg_path, sub_name, in_sr, out_sr, is_wgs84, allowed_layers, messages):
        sub_fc = os.path.join(dwg_path, sub_name)
        if not arcpy.Exists(sub_fc):
            messages.addMessage("  -> Sub-layer {0}: tidak ada di file DWG.".format(sub_name))
            return []

        total_raw = 0
        try:
            total_raw = int(arcpy.management.GetCount(sub_fc)[0])
        except Exception:
            pass

        if total_raw == 0:
            messages.addMessage("  -> Sub-layer {0}: 0 fitur mentah di DWG.".format(sub_name))
            return []

        tmp_name = "tmp_ventura_{0}_{1}".format(sub_name.lower(), uuid.uuid4().hex[:8])
        tmp_fc = os.path.join("in_memory", tmp_name)
        features = []

        try:
            arcpy.management.CopyFeatures(sub_fc, tmp_fc)

            desc = arcpy.Describe(tmp_fc)
            fc_sr = desc.spatialReference
            if (fc_sr is None or fc_sr.name == "Unknown" or fc_sr.factoryCode == 0) and in_sr is not None:
                arcpy.management.DefineProjection(tmp_fc, in_sr)
                messages.addMessage("     [{0}] CRS Unknown -> diterapkan CRS asal: {1}".format(sub_name, in_sr.name))

            # Biarkan geometri 100% apa adanya sesuai kondisi asli DWG (tanpa Densify / perubahan vertex)
            fields_obj = arcpy.ListFields(tmp_fc)
            usable_fields = [
                f.name
                for f in fields_obj
                if f.type not in ("Geometry", "OID", "Blob", "Raster")
                and f.name.upper() not in ("SHAPE_LENGTH", "SHAPE_AREA")
            ]
            preferred = [
                "Layer", "Entity", "Handle", "TxtMemo", "Text", "TextString",
                "RefName", "Color", "Linetype", "Elevation", "Angle", "Height",
                "ScaleX", "ScaleY", "HorizAlign", "VertAlign"
            ]
            selected_fields = [f for f in preferred if f in usable_fields]
            for f in usable_fields:
                if f not in selected_fields and len(selected_fields) < 22:
                    selected_fields.append(f)

            force_pt = sub_name.lower() == "annotation"

            # Hitung fallback tinggi teks asli (meter) dari bounding box native bila atribut Height kosong/0
            native_bbox_heights = {}
            if force_pt:
                try:
                    sr_is_proj = getattr(desc.spatialReference, "type", "") == "Projected"
                    with arcpy.da.SearchCursor(tmp_fc, ["OID@", "SHAPE@"]) as h_cur:
                        for oid_val, n_geom in h_cur:
                            if n_geom is None:
                                continue
                            ext = n_geom.extent
                            dx_raw = abs(float(ext.XMax) - float(ext.XMin))
                            dy_raw = abs(float(ext.YMax) - float(ext.YMin))
                            raw_dim = min(dx_raw, dy_raw) if (dx_raw > 0 and dy_raw > 0) else max(dx_raw, dy_raw)
                            if raw_dim > 0:
                                h_m = raw_dim if sr_is_proj else raw_dim * 111320.0
                                if 0.05 <= h_m <= 250.0:
                                    native_bbox_heights[oid_val] = round(h_m, 3)
                except Exception:
                    pass

            cursor_fields = (["OID@", "SHAPE@"] + selected_fields) if force_pt else (["SHAPE@"] + selected_fields)

            with arcpy.da.SearchCursor(tmp_fc, cursor_fields, spatial_reference=out_sr) as cur:
                for row in cur:
                    if force_pt:
                        oid_val = row[0]
                        geom = row[1]
                        attr_start_idx = 2
                    else:
                        oid_val = None
                        geom = row[0]
                        attr_start_idx = 1

                    if geom is None:
                        continue

                    props = {"_cad_sublayer": sub_name}
                    for i, fname in enumerate(selected_fields, start=attr_start_idx):
                        cval = cls._clean_prop_val(row[i])
                        if cval is not None:
                            props[fname] = cval

                    if allowed_layers:
                        lyr_val = str(props.get("Layer") or "").strip().upper()
                        if lyr_val not in allowed_layers:
                            continue

                    if force_pt:
                        txt = (
                            props.get("TxtMemo")
                            or props.get("Text")
                            or props.get("TextString")
                            or props.get("RefName")
                        )
                        if not txt:
                            continue
                        props["Text"] = str(txt).strip()

                        raw_h = props.get("Height")
                        try:
                            h_num = float(raw_h) if raw_h is not None else 0.0
                        except Exception:
                            h_num = 0.0
                        if h_num > 0:
                            props["_cad_height_m"] = round(h_num, 3)
                        elif oid_val in native_bbox_heights:
                            props["_cad_height_m"] = native_bbox_heights[oid_val]

                        raw_ang = props.get("Angle")
                        try:
                            if raw_ang is not None:
                                props["_cad_angle_deg"] = round(float(raw_ang), 3)
                        except Exception:
                            pass

                    gj_geom = cls._geom_to_geojson(geom, is_wgs84, force_point=force_pt)
                    if gj_geom is None:
                        continue

                    features.append({
                        "type": "Feature",
                        "geometry": gj_geom,
                        "properties": props,
                    })

            messages.addMessage(
                "  -> Sub-layer {0}: {1} fitur mentah -> {2} fitur berhasil diekspor.".format(
                    sub_name, total_raw, len(features)
                )
            )
            return features
        finally:
            try:
                if arcpy.Exists(tmp_fc):
                    arcpy.management.Delete(tmp_fc)
            except Exception:
                pass

    @staticmethod
    def _write_geojson(out_path, features):
        out_dir = os.path.dirname(out_path)
        if out_dir and not os.path.exists(out_dir):
            os.makedirs(out_dir)
        fc = {
            "type": "FeatureCollection",
            "features": features,
        }
        with open(out_path, "w", encoding="utf-8") as fp:
            json.dump(fc, fp, ensure_ascii=False)

    def execute(self, parameters, messages):
        in_dwg = parameters[0].valueAsText
        out_geojson = parameters[1].valueAsText
        in_sr = parameters[2].value
        export_mode = parameters[3].valueAsText or "Gabungan (Garis + Anotasi dalam 1 File)"
        layer_filter_raw = parameters[4].valueAsText or ""
        include_points = bool(parameters[5].value)
        output_wgs84 = True if parameters[6].value is None else bool(parameters[6].value)

        if not in_dwg or not os.path.exists(in_dwg):
            raise arcpy.ExecuteError("File DWG/DXF tidak ditemukan: {0}".format(in_dwg))

        if in_sr is None or getattr(in_sr, "name", "Unknown") == "Unknown":
            try:
                in_sr = arcpy.SpatialReference(23867)
                messages.addWarning("CRS DWG tidak dipilih/Unknown -> memakai fallback EPSG:23867 (DGN95 UTM 47N).")
            except Exception:
                in_sr = None

        out_sr = arcpy.SpatialReference(4326) if output_wgs84 else in_sr
        allowed_layers = set(
            x.strip().upper() for x in layer_filter_raw.split(",") if x.strip()
        )

        messages.addMessage("Membaca CAD DWG: {0}".format(in_dwg))

        line_feats = []
        annot_feats = []
        pt_feats = []

        if "Hanya Anotasi" not in export_mode:
            line_feats.extend(
                self._extract_sublayer(in_dwg, "Polyline", in_sr, out_sr, output_wgs84, allowed_layers, messages)
            )
            line_feats.extend(
                self._extract_sublayer(in_dwg, "Polygon", in_sr, out_sr, output_wgs84, allowed_layers, messages)
            )

        if "Hanya Garis" not in export_mode:
            annot_feats.extend(
                self._extract_sublayer(in_dwg, "Annotation", in_sr, out_sr, output_wgs84, allowed_layers, messages)
            )

        if include_points:
            pt_feats.extend(
                self._extract_sublayer(in_dwg, "Point", in_sr, out_sr, output_wgs84, allowed_layers, messages)
            )

        if export_mode.startswith("Terpisah"):
            base, ext = os.path.splitext(out_geojson)
            if not ext:
                ext = ".geojson"
            created = []
            if line_feats:
                p_line = base + "_garis" + ext
                self._write_geojson(p_line, line_feats)
                created.append("{0} ({1} fitur)".format(p_line, len(line_feats)))
            if annot_feats:
                p_ann = base + "_anotasi" + ext
                self._write_geojson(p_ann, annot_feats)
                created.append("{0} ({1} fitur)".format(p_ann, len(annot_feats)))
            if pt_feats:
                p_pt = base + "_point" + ext
                self._write_geojson(p_pt, pt_feats)
                created.append("{0} ({1} fitur)".format(p_pt, len(pt_feats)))
            if not created:
                raise arcpy.ExecuteError("Tidak ada fitur yang cocok untuk diekspor.")
            messages.addMessage("SUKSES! File dibuat: " + " | ".join(created))
        else:
            if "Hanya Anotasi" in export_mode:
                all_feats = annot_feats + pt_feats
            elif "Hanya Garis" in export_mode:
                all_feats = line_feats
            else:
                all_feats = line_feats + annot_feats + pt_feats

            if not all_feats:
                raise arcpy.ExecuteError("Tidak ada fitur yang bisa diekspor ke GeoJSON.")
            self._write_geojson(out_geojson, all_feats)
            messages.addMessage(
                "SUKSES! Total {0} fitur ({1} Garis/Polygon, {2} Anotasi, {3} Point) ditulis ke: {4}".format(
                    len(all_feats), len(line_feats), len(annot_feats), len(pt_feats), out_geojson
                )
            )
