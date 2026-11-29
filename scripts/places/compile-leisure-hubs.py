"""Compile a candidate leisure inventory from regional OpenStreetMap extracts."""

import argparse
import json
import math
import re
from pathlib import Path
from tempfile import NamedTemporaryFile
from urllib.parse import urlparse

import osmium
from shapely.affinity import scale
from shapely.geometry import Point, shape
from shapely.ops import unary_union
from shapely.strtree import STRtree

ARCADES = {"amusement_arcade", "video_arcade"}
INDOOR = {"indoor_play", "amusement_center", "family_entertainment_center", "trampoline_park"}
PARKS = {"theme_park", "amusement_park"}
NON_PUBLIC = {"no", "private", "employees"}
ACTIVITIES = {
    "bowling": "bowling", "bowling_alley": "bowling", "9pin": "bowling", "10pin": "bowling",
    "laser_tag": "laser-tag", "laser_game": "laser-tag", "trampoline": "trampoline",
    "trampoline_park": "trampoline", "karting": "karting", "amusement_arcade": "arcade",
    "video_arcade": "arcade", "indoor_play": "indoor-play",
}
FACTORY = osmium.geom.GeoJSONFactory()


def tags_for(tags, key):
    return {value.strip() for value in tags.get(key, "").split(";") if value.strip()}


def group(tags):
    if (not tags.get("name") or tags.get("access") in NON_PUBLIC or tags.get("attraction")
        or tags.get("disused") == "yes" or tags.get("abandoned") == "yes"
        or tags.get("amenity") in {"casino", "cinema", "school", "kindergarten"}
        or tags.get("shop") in {"mall", "department_store"}
        or tags.get("leisure") in {"playground", "pitch", "track", "adult_gaming_centre"}):
        return None
    leisure = tags_for(tags, "leisure")
    tourism = tags_for(tags, "tourism")
    sports = tags_for(tags, "sport")
    activities = sorted({ACTIVITIES[tag] for tag in leisure | sports if tag in ACTIVITIES})
    inside = tags.get("indoor") in {"yes", "area", "room"} or bool(leisure & (ARCADES | INDOOR))
    if (tourism | leisure) & PARKS and not inside:
        return "theme-park", activities
    if len(activities) > 1:
        return "multi-activity", activities
    if leisure & ARCADES:
        return "arcade", activities
    dedicated_venue = leisure & (INDOOR | {"bowling_alley", "laser_tag"})
    indoor_activity = inside and (activities or (tourism | leisure) & PARKS)
    single_indoor_sport = len(sports) == 1 and bool({"bowling", "trampoline"} & set(activities))
    if dedicated_venue or indoor_activity or single_indoor_sport:
        return "indoor", activities
    return None


def metres(geometry, latitude=49):
    return scale(geometry, xfact=111195 * math.cos(math.radians(latitude)),
                 yfact=111195, origin=(0, 0))


def point_row(identifier, point, kind, name=None):
    return {"id": identifier, **coordinates(point), "kind": kind, **({"name": name} if name else {})}


def coordinates(point):
    return {"lon": round(point.x, 7), "lat": round(point.y, 7)}


def url(tags):
    value = tags.get("website") or tags.get("contact:website")
    if value and urlparse(value).scheme in ("https", "http") and urlparse(value).hostname and not any(c.isspace() for c in value):
        return value
    return None


def scan(path):
    venues, access, memberships = {}, {}, {}
    keys = ("leisure", "tourism", "sport", "amenity", "entrance", "barrier", "shop", "type", "office")
    stream = osmium.FileProcessor(path).with_locations().with_areas().with_filter(osmium.filter.KeyFilter(*keys))
    timestamp = stream.header.get("osmosis_replication_timestamp")
    for obj in stream:
        tags = dict(obj.tags)
        kind = obj.type_str()
        if kind == "r" and tags.get("type") == "site":
            memberships[f"relation:{obj.id}"] = [
                ({"n": "node", "w": "way", "r": "relation"}[m.type] + f":{m.ref}", m.role) for m in obj.members
            ]
        if kind not in ("n", "a"):
            continue
        try:
            geometry = Point(obj.location.lon, obj.location.lat) if kind == "n" else None
            identifier = f"node:{obj.id}" if kind == "n" else f"{'way' if obj.from_way() else 'relation'}:{obj.orig_id()}"
        except osmium.InvalidLocationError:
            continue
        classification = group(tags)
        allowed = not (tags.get("access") in NON_PUBLIC or tags.get("foot") in NON_PUBLIC or tags.get("attraction"))
        is_ticket = allowed and (tags.get("shop") == "ticket" or tags.get("amenity") == "ticket_booth")
        is_gate = kind == "n" and allowed and (
            tags.get("entrance") in ("main", "yes") or
            (tags.get("barrier") == "turnstile" and not tags.get("entrance"))
        )
        if not (classification or is_ticket or is_gate):
            continue
        if kind == "a":
            try:
                geometry = shape(json.loads(FACTORY.create_multipolygon(obj)))
            except (ValueError, RuntimeError):
                continue
            if geometry.is_empty or not geometry.is_valid:
                continue
        point = geometry if kind == "n" else geometry.representative_point()
        # This compilation is for origins in Île-de-France and their regional surroundings.
        if not (1 <= point.x <= 4 and 47.9 <= point.y <= 49.7):
            continue
        if is_gate or is_ticket:
            access[identifier] = (point, "ticket" if is_ticket else "entrance",
                                  tags.get("entrance") == "main", tags.get("name"))
        if classification:
            category, activities = classification
            venues[identifier] = {
                "name": tags["name"].strip(), "category": category, "activities": activities, "tags": tags,
                "point": point, "outline": geometry if kind == "a" else None,
            }
    return venues, access, memberships, timestamp


def same_name(first, second):
    return re.sub(r"\W+", "", first.casefold()) == re.sub(r"\W+", "", second.casefold())


def collect_groups(venues, memberships):
    parents = {}
    outlines = [identifier for identifier, v in venues.items() if v["outline"] is not None]
    for identifier, links in memberships.items():
        if identifier in venues:
            for member_id, role in links:
                if member_id in venues and role not in ("entrance", "exit"):
                    parents[member_id] = identifier
    for identifier, venue in venues.items():
        if identifier in parents:
            continue
        candidates = []
        for other_id in outlines:
            if identifier == other_id:
                continue
            other = venues[other_id]
            outline = other["outline"]
            if venue["outline"] is not None and (outline.area <= venue["outline"].area or not outline.covers(venue["outline"])):
                continue
            if not outline.covers(venue["point"]):
                continue
            same = same_name(venue["name"], other["name"])
            regional = venue["category"] == other["category"] == "theme-park"
            contained_activity = other["category"] in {"indoor", "multi-activity", "arcade"} and venue["category"] != "theme-park"
            if same or regional or contained_activity:
                candidates.append((not same, outline.area, other_id))
        if candidates:
            parents[identifier] = min(candidates)[-1]
    # An identically tagged nearby node and outline can be offset from one another.
    # Only the exact same normalized name and the same category imply a shared POI.
    for identifier, venue in venues.items():
        if identifier in parents or venue["outline"] is not None or venue["category"] == "theme-park":
            continue
        for other_id in outlines:
            other = venues[other_id]
            if (venue["category"] == other["category"] and same_name(venue["name"], other["name"])
                and metres(other["outline"]).distance(metres(venue["point"])) <= 35):
                parents[identifier] = other_id
                break
    # Separate polygons of the same named facility can straddle a street.
    # Merge only nearby matching outlines, and keep similarly named sites farther apart.
    outlines.sort(key=lambda identifier: (-venues[identifier]["outline"].area, identifier))
    for index, other_id in enumerate(outlines):
        if other_id in parents:
            continue
        other = venues[other_id]
        for identifier in outlines[index + 1:]:
            if identifier in parents:
                continue
            venue = venues[identifier]
            if (venue["category"] == other["category"] and same_name(venue["name"], other["name"])
                and metres(other["point"]).distance(metres(venue["point"])) <= 200
                and metres(other["outline"]).distance(metres(venue["outline"])) <= 35):
                parents[identifier] = other_id
    groups = {}
    for identifier in venues:
        root, visited = identifier, set()
        while root in parents and root not in visited:
            visited.add(root)
            root = parents[root]
        if root in visited:
            root = min(visited)
        groups.setdefault(root, []).append(identifier)
    return groups


def destination_points(identifier, venue, access, index, access_ids, links):
    outline = venue["outline"]
    if outline is None:
        if venue["category"] == "theme-park":
            return []
        return [point_row(identifier, venue["point"], "venue")]
    explicit = {member for member, role in links if role in ("entrance", "main_entrance", "access")}
    regional = venue["category"] == "theme-park"
    boundary = metres(outline.boundary)
    mapped = []
    for i in index.query(outline.buffer(.0003)):
        access_id = access_ids[i]
        point, kind, main, name = access[access_id]
        boundary_distance = boundary.distance(metres(point))
        if access_id in explicit or (kind == "entrance" and boundary_distance <= 3):
            mapped.append((0 if access_id in explicit or main else 1, access_id, point, kind, name))
        elif regional and kind == "ticket" and outline.covers(point):
            mapped.append((2, access_id, point, kind, name))
    # For resorts with a mapped ticket office well within the site outline,
    # select the admission zone. The outline can include hotel and car entrances.
    if regional and any(item[3] == "ticket" for item in mapped) and not any(item[0] == 0 for item in mapped):
        mapped = [item for item in mapped if item[3] == "ticket"]
    chosen = []
    for _, access_id, point, kind, name in sorted(mapped, key=lambda item: (item[0], item[1])):
        if any(metres(point).distance(metres(previous)) < 40 for previous, _ in chosen):
            continue
        chosen.append((point, point_row(access_id, point, kind, name)))
    # If an exclusively allocated indoor room has been mapped, use its POI
    # coordinate when a separate door is absent. Sites and building compounds
    # need a documented entrance or a separately mapped venue node.
    if not chosen and venue["tags"].get("indoor") in ("area", "room"):
        return [point_row(identifier, venue["point"], "venue")]
    return [item for _, item in chosen[:2]]


def measure(geometry, point):
    return max(1, round(metres(geometry, point.y).area))


def venue_area(identifier, venue, children, venues, evidence):
    external = evidence.get(identifier)
    if external and venue["category"] != "theme-park":
        website = url(venue["tags"])
        source_host = urlparse(external["sourceUrl"]).hostname.removeprefix("www.")
        if website and urlparse(website).hostname.removeprefix("www.") == source_host:
            return {key: external[key] for key in ("m2", "basis", "sourceUrl", "reviewedOn")} | {"kind": "indoor-reported"}
    outline = venue["outline"]
    if outline is None:
        return None
    if venue["category"] == "theme-park":
        park_children = [child for child in children
                         if venues[child]["category"] == "theme-park" and venues[child]["outline"] is not None]
        distinct = [child for child in park_children if not same_name(venue["name"], venues[child]["name"])]
        is_compound = len(distinct) > 1
        source_ids = distinct if is_compound else [identifier, *(child for child in park_children if child not in distinct)]
        footprint = unary_union([venues[child]["outline"] for child in source_ids])
        return {"m2": measure(footprint, venue["point"]),
                "kind": "park-group-footprint" if is_compound else "park-footprint", "sourceIds": source_ids}
    if venue["tags"].get("indoor") in ("room", "area"):
        return {"m2": measure(outline, venue["point"]), "kind": "indoor-footprint"}
    return None


def assemble(venues, access, memberships, evidence):
    access_ids = list(access)
    index = STRtree([item[0] for item in access.values()])
    for identifier, group_ids in sorted(collect_groups(venues, memberships).items()):
        venue = venues[identifier]
        children = [item for item in group_ids if item != identifier]
        acts = sorted(set().union(*(venues[item]["activities"] for item in group_ids)))
        category = venue["category"]
        if category != "theme-park" and len(acts) > 1:
            category = "multi-activity"
        targets = []
        for member in sorted(children + [identifier], key=lambda item: (
            venues[item]["category"] != "theme-park", item == identifier and len(children) > 0, item
        )):
            if category == "theme-park" and venues[member]["category"] != "theme-park":
                continue
            for point in destination_points(member, venues[member], access, index, access_ids, memberships.get(member, [])):
                if point["id"] not in {target["id"] for target in targets}:
                    targets.append(point)
        site = {"id": identifier, "name": venue["name"], "category": category, **coordinates(venue["point"]),
                "accesses": targets[:2]}
        website = url(venue["tags"])
        if website:
            site["website"] = website
        if acts:
            site["activities"] = acts
        subsites = list(dict.fromkeys(venues[item]["name"] for item in children if not same_name(venue["name"], venues[item]["name"])))
        if subsites:
            site["subsites"] = subsites
        area = venue_area(identifier, venue, children, venues, evidence)
        if area:
            site["area"] = area
        address = ((evidence.get(identifier, {}).get("siteLabel") if area and area["kind"] == "indoor-reported" else None)
                   or venue["tags"].get("addr:city") or venue["tags"].get("contact:city") or venue["tags"].get("addr:place"))
        if address:
            site["city"] = address
        yield site


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--idf", type=Path, required=True)
    parser.add_argument("--picardie", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--evidence", type=Path)
    args = parser.parse_args()
    venues, accesses, memberships, sources = {}, {}, {}, []
    for region, path in (("idf", args.idf), ("picardie", args.picardie)):
        print(f"Extracting {region}: {path}", flush=True)
        source_venues, source_accesses, source_memberships, timestamp = scan(str(path))
        if not timestamp or not source_venues:
            raise ValueError(f"Missing metadata or places in {path}")
        sources.append({"region": region, "osmTimestamp": timestamp})
        venues.update(source_venues)
        accesses.update(source_accesses)
        memberships.update(source_memberships)
    evidence = json.loads(args.evidence.read_text(encoding="utf-8-sig")) if args.evidence else {}
    catalogue = {"schemaVersion": 1, "sources": sources, "hubs": list(assemble(venues, accesses, memberships, evidence))}
    target = NamedTemporaryFile("w", encoding="utf-8", dir=args.out.parent, delete=False)
    temporary_path = Path(target.name)
    try:
        with target:
            json.dump(catalogue, target, ensure_ascii=False, indent=2)
            target.write("\n")
        temporary_path.replace(args.out)
    finally:
        temporary_path.unlink(missing_ok=True)
    print(f"{len(catalogue['hubs'])} hubs in {args.out}")


if __name__ == "__main__":
    main()
