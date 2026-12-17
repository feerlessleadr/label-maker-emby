using System;
using System.Linq;

namespace LabelMaker.Core.Inbox
{
    /// <summary>One inbox folder paired with the library folder its albums go to (plus what is allowed to happen automatically).</summary>
    public sealed class Lane
    {
        /// <summary>A short stable id (letters, digits, '-' and '_'); part of every album's id, so it never changes once albums are queued.</summary>
        public string Id { get; set; } = string.Empty;

        public string Name { get; set; } = string.Empty;

        /// <summary>The folder watched for downloads, as the server sees it.</summary>
        public string InboxPath { get; set; } = string.Empty;

        /// <summary>The library folder albums are filed into.</summary>
        public string LibraryPath { get; set; } = string.Empty;

        /// <summary>False means "always ask me": every album of this lane waits for review even when it is a certain match.</summary>
        public bool AutoApply { get; set; } = true;

        /// <summary>The destination albums go to unless a person chooses another (empty: the destination whose folder is <see cref="LibraryPath"/>, if any).</summary>
        public string DefaultDestinationId { get; set; } = string.Empty;

        /// <summary>Every folder an album of this lane may be filed into (the same list for every lane). <see cref="LibraryPath"/> is the default one.</summary>
        public System.Collections.Generic.IReadOnlyList<Destination> Destinations { get; set; } = System.Array.Empty<Destination>();

        /// <summary>
        /// The lane as it is for one album: <see cref="LibraryPath"/> is the folder that album was sent to. An empty id (or the lane's own default)
        /// is the lane itself; an id no destination has returns false, so nothing is ever filed in a folder nobody chose.
        /// </summary>
        public bool TryForDestination(string? destinationId, out Lane lane)
        {
            lane = this;
            if (string.IsNullOrEmpty(destinationId) || destinationId == DefaultDestinationId) return true;
            var found = Destinations.FirstOrDefault(d => d.Id == destinationId);
            if (found == null) return false;
            lane = new Lane
            {
                Id = Id, Name = Name, InboxPath = InboxPath, LibraryPath = found.Path, AutoApply = AutoApply,
                DefaultDestinationId = destinationId!, Destinations = Destinations,
            };
            return true;
        }

        /// <summary>The destination albums of this lane go to by default, or null when the lane still names a plain library folder.</summary>
        public Destination? DefaultDestination =>
            Destinations.FirstOrDefault(d => d.Id == DefaultDestinationId && DefaultDestinationId.Length > 0)
            ?? Destinations.FirstOrDefault(d => string.Equals(d.Path.TrimEnd('\\', '/'), LibraryPath.TrimEnd('\\', '/'), StringComparison.OrdinalIgnoreCase));

        /// <summary>Names of the other destinations that already hold a folder with this library-relative path (an album filed there before).</summary>
        public System.Collections.Generic.List<string> OtherDestinationsHolding(string relativeFolder, Func<string, bool> directoryExists)
        {
            var found = new System.Collections.Generic.List<string>();
            if (string.IsNullOrEmpty(relativeFolder)) return found;
            foreach (var d in Destinations)
            {
                if (string.Equals(d.Path.TrimEnd('\\', '/'), LibraryPath.TrimEnd('\\', '/'), StringComparison.OrdinalIgnoreCase)) continue;
                if (directoryExists(System.IO.Path.Combine(d.Path, relativeFolder))) found.Add(d.Name);
            }
            return found;
        }
    }

    /// <summary>Who can see a folder in Emby, by user name.</summary>
    public sealed class Audience
    {
        public System.Collections.Generic.List<string> Can { get; set; } = new System.Collections.Generic.List<string>();

        public System.Collections.Generic.List<string> Cannot { get; set; } = new System.Collections.Generic.List<string>();
    }

    /// <summary>One folder albums can be filed into: a folder inside a library (an Emby music library can hold several), with the name people know it by.</summary>
    public sealed class Destination
    {
        /// <summary>A short stable id (letters, digits, '-' and '_'); never changes once chosen for an album.</summary>
        public string Id { get; set; } = string.Empty;

        public string Name { get; set; } = string.Empty;

        /// <summary>The folder, as the server sees it.</summary>
        public string Path { get; set; } = string.Empty;

        /// <summary>The Emby library this folder belongs to (shown next to the name; empty when it is not inside one).</summary>
        public string LibraryName { get; set; } = string.Empty;
    }

    /// <summary>What discovery finds in an inbox: one album folder, or one loose single track.</summary>
    public sealed class AlbumUnit
    {
        /// <summary>Stable across scans: the same folder (or single file) in the same lane always has the same id.</summary>
        public string Id { get; set; } = string.Empty;

        public string LaneId { get; set; } = string.Empty;

        /// <summary>The folder holding the audio (for a merged "CD1/CD2" album, the folder above the disc folders).</summary>
        public string Folder { get; set; } = string.Empty;

        /// <summary>The folder path below the inbox, for showing to people.</summary>
        public string RelativeFolder { get; set; } = string.Empty;

        /// <summary>"Album" (everything in a folder is one album) or "Single" (one loose track, from a "Singles" folder).</summary>
        public string Kind { get; set; } = UnitKind.Album;

        public System.Collections.Generic.List<string> Files { get; set; } = new System.Collections.Generic.List<string>();

        /// <summary>Changes whenever a file is added, removed, resized or rewritten. An unchanged fingerprint for long enough means the download is finished.</summary>
        public string Fingerprint { get; set; } = string.Empty;

        /// <summary>True while a temporary download file (.part, .crdownload, a sync temp file) sits in the folder: the album is not finished.</summary>
        public bool HasTemporaryFiles { get; set; }
    }

    public static class UnitKind
    {
        public const string Album = "Album";
        public const string Single = "Single";
    }
}
