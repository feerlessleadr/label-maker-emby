using System;
using System.Linq;
using LabelMaker.Core.Engine;
using LabelMaker.Core.Inbox;
using LabelMaker.Core.Notifications;
using MediaBrowser.Model.Plugins;

namespace LabelMaker;

/// <summary>One lane: an inbox folder watched for downloads, and the library folder albums are filed into.</summary>
public class LaneConfig
{
	/// <summary>A short id that never changes once albums are queued (letters, digits, dashes, underscores).</summary>
	public string Id { get; set; } = string.Empty;

	public string Name { get; set; } = string.Empty;

	public string InboxPath { get; set; } = string.Empty;

	/// <summary>The default folder albums are filed into. When <see cref="DefaultDestinationId"/> names a destination, that destination's folder is used and this is only a copy kept for older versions.</summary>
	public string LibraryPath { get; set; } = string.Empty;

	/// <summary>The destination albums go to unless a person chooses another. Empty on settings saved before destinations existed: <see cref="LibraryPath"/> is used.</summary>
	public string DefaultDestinationId { get; set; } = string.Empty;

	/// <summary>False means always ask: every album of this lane waits for review, even a certain match.</summary>
	public bool AutoApply { get; set; } = true;
}

/// <summary>One folder albums can be filed into (a folder inside an Emby library, or any folder the server can reach).</summary>
public class DestinationConfig
{
	/// <summary>A short id that never changes once an album has chosen it (letters, digits, dashes, underscores).</summary>
	public string Id { get; set; } = string.Empty;

	public string Name { get; set; } = string.Empty;

	public string Path { get; set; } = string.Empty;
}

/// <summary>Saved settings (LabelMaker.xml).</summary>
public class PluginConfiguration : BasePluginConfiguration
{
	public LaneConfig[] Lanes { get; set; } = new LaneConfig[0];

	/// <summary>The folders albums can be filed into. A lane's library folder that is not listed here is treated as one (see <see cref="ToEngineSettings"/>).</summary>
	public DestinationConfig[] Destinations { get; set; } = new DestinationConfig[0];

	/// <summary>While true nothing is looked at or changed (only lane problems are still reported).</summary>
	public bool Paused { get; set; }

	/// <summary>While true nothing is changed automatically: albums that would be filed show as Ready. A person's choice on the review screen is still carried out. The owner switches this off.</summary>
	public bool DryRun { get; set; } = true;

	/// <summary>How often the inbox is looked at, in seconds.</summary>
	public int PassSeconds { get; set; } = 60;

	/// <summary>How long an album's files must stay unchanged before it counts as finished downloading, in seconds.</summary>
	public int StableSeconds { get; set; } = 60;

	/// <summary>The most albums handled in one check.</summary>
	public int MaxPerPass { get; set; } = 20;

	public double AutoThreshold { get; set; } = 0.92;

	public double ReviewThreshold { get; set; } = 0.60;

	public double MinFileScore { get; set; } = 0.5;

	public double Margin { get; set; } = 0.05;

	public int MaxReleaseGroups { get; set; } = 5;

	/// <summary>False: editions that list the same titles in the same places are interchangeable. True: they must also be the same recordings.</summary>
	public bool EditionsMustBeSameRecordings { get; set; }

	/// <summary>Two-letter codes, comma separated, in order of preference.</summary>
	public string PreferredCountries { get; set; } = "US, XW, GB";

	/// <summary>A Picard file naming script. Empty means Picard's stock script.</summary>
	public string NamingScript { get; set; } = string.Empty;

	public int Id3Version { get; set; } = 4;

	public bool WriteId3v1 { get; set; } = true;

	/// <summary>After an album is filed and its library folder has no cover image, download the release's front cover from the Cover Art Archive.</summary>
	public bool DownloadCoverArt { get; set; } = true;

	/// <summary>An email or web address added to the User-Agent sent to MusicBrainz, so they can reach you if something goes wrong. Optional.</summary>
	public string MusicBrainzContact { get; set; } = string.Empty;

	/// <summary>Phone alerts (docs/NOTIFICATIONS.md): a master switch and one per event.</summary>
	public bool SendPhoneAlerts { get; set; } = true;

	public bool AlertNeedsReview { get; set; } = true;

	public bool AlertAutoApplied { get; set; }

	public bool AlertAlbumFailed { get; set; } = true;

	public bool AlertLaneProblem { get; set; } = true;

	public bool AlertServiceTrouble { get; set; }

	public bool AlertPassFinished { get; set; } = true;

	/// <summary>The engine's view of these settings.</summary>
	public EngineSettings ToEngineSettings(string accountName)
	{
		var destinations = (Destinations ?? new DestinationConfig[0]).Select((DestinationConfig d) => new Destination
		{
			Id = (d.Id ?? string.Empty).Trim(),
			Name = (d.Name ?? string.Empty).Trim(),
			Path = (d.Path ?? string.Empty).Trim(),
		}).ToList();
		var lanes = (Lanes ?? new LaneConfig[0]).Select((LaneConfig l) =>
		{
			var lane = new Lane
			{
				Id = (l.Id ?? string.Empty).Trim(),
				Name = (l.Name ?? string.Empty).Trim(),
				InboxPath = (l.InboxPath ?? string.Empty).Trim(),
				LibraryPath = (l.LibraryPath ?? string.Empty).Trim(),
				AutoApply = l.AutoApply,
				DefaultDestinationId = (l.DefaultDestinationId ?? string.Empty).Trim(),
			};
			var named = lane.DefaultDestinationId.Length > 0 ? destinations.FirstOrDefault((Destination d) => d.Id == lane.DefaultDestinationId) : null;
			if (named != null)
			{
				lane.LibraryPath = named.Path; // the destination is the one truth
			}
			else if (lane.DefaultDestinationId.Length == 0 && lane.LibraryPath.Length > 0)
			{
				// Settings saved before destinations existed: the lane's library folder is a destination of its own.
				var same = destinations.FirstOrDefault((Destination d) => string.Equals(d.Path.TrimEnd((char)92, (char)47), lane.LibraryPath.TrimEnd((char)92, (char)47), StringComparison.OrdinalIgnoreCase));
				if (same == null)
				{
					string id = ("lane-" + lane.Id);
					if (id.Length > 40) id = id.Substring(0, 40);
					string name = lane.Name.Length > 0 ? lane.Name : lane.Id;
					if (destinations.Any((Destination d) => string.Equals(d.Name, name, StringComparison.OrdinalIgnoreCase))) name += " (" + lane.Id + ")";
					same = new Destination { Id = id, Name = name, Path = lane.LibraryPath };
					destinations.Add(same);
				}
				lane.DefaultDestinationId = same.Id;
			}
			return lane;
		}).ToList();
		foreach (Lane lane in lanes)
		{
			lane.Destinations = destinations;
		}
		return new EngineSettings
		{
			Lanes = lanes,
			Destinations = destinations,
			Paused = Paused,
			DryRun = DryRun,
			PassSeconds = PassSeconds,
			StableSeconds = StableSeconds,
			MaxPerPass = MaxPerPass,
			AutoThreshold = AutoThreshold,
			ReviewThreshold = ReviewThreshold,
			MinFileScore = MinFileScore,
			Margin = Margin,
			MaxReleaseGroups = MaxReleaseGroups,
			EditionsMustBeSameRecordings = EditionsMustBeSameRecordings,
			PreferredCountries = (PreferredCountries ?? string.Empty).Split(new[] { ',', ';', ' ' }, StringSplitOptions.RemoveEmptyEntries).Select((string c) => c.Trim().ToUpperInvariant()).ToList(),
			NamingScript = NamingScript ?? string.Empty,
			Id3Version = Id3Version,
			WriteId3v1 = WriteId3v1,
			DownloadCoverArt = DownloadCoverArt,
			AccountName = accountName,
			Notifications = new NotificationSettings
			{
				SendPhoneAlerts = SendPhoneAlerts,
				NeedsReview = AlertNeedsReview,
				AutoApplied = AlertAutoApplied,
				AlbumFailed = AlertAlbumFailed,
				LaneProblem = AlertLaneProblem,
				ServiceTrouble = AlertServiceTrouble,
				PassFinished = AlertPassFinished,
			},
		};
	}
}
