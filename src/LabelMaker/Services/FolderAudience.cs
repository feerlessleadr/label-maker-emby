using System;
using System.Collections.Generic;
using System.Linq;
using LabelMaker.Core.Inbox;
using MediaBrowser.Controller.Library;
using MediaBrowser.Model.Entities;

namespace LabelMaker.Services;

/// <summary>
/// Which Emby users can see a folder, read from Emby's own settings: the libraries each user is allowed (EnableAllFolders / EnabledFolders) and the
/// folders inside a library that are switched off for them (ExcludedSubFolders). When Emby's answer cannot be understood (an exclusion that is not a
/// folder path) it says nothing rather than guess, because a wrong "everyone can see this" is worse than no answer.
/// </summary>
internal static class FolderAudience
{
	private static readonly object Sync = new object();

	private static List<VirtualFolderInfo> _folders = new List<VirtualFolderInfo>();

	private static DateTime _loadedAt = DateTime.MinValue;

	/// <summary>The libraries and their folders (cached for half a minute: the settings page and the status ask often).</summary>
	public static IReadOnlyList<VirtualFolderInfo> Libraries()
	{
		lock (Sync)
		{
			if (DateTime.UtcNow - _loadedAt < TimeSpan.FromSeconds(30)) return _folders;
			try
			{
				_folders = Plugin.Instance!.LibraryManager.GetVirtualFolders().Where(f => f.Locations != null).ToList();
				_loadedAt = DateTime.UtcNow;
			}
			catch (Exception e)
			{
				Plugin.Log("The library list could not be read: " + e.GetType().Name + " " + e.Message);
			}
			return _folders;
		}
	}

	/// <summary>The name of the library that holds this folder, or an empty text.</summary>
	public static string LibraryNameOf(string path)
	{
		var library = LibraryOf(path);
		return library?.Name ?? string.Empty;
	}

	private static VirtualFolderInfo? LibraryOf(string path) =>
		Libraries().FirstOrDefault(f => f.Locations.Any(l => IsSameOrInside(path, l)));

	/// <summary>Who can see the folder, or null when it is not inside a library or Emby's settings cannot be read with certainty.</summary>
	public static Audience? Of(string path)
	{
		try
		{
			var library = LibraryOf(path);
			if (library == null) return null;
			var ids = new[] { library.ItemId, library.Id, library.Guid }.Where(s => !string.IsNullOrEmpty(s)).ToHashSet(StringComparer.OrdinalIgnoreCase);
			var result = new Audience();
#pragma warning disable CS0618 // Emby marks the whole user list obsolete; a handful of accounts is exactly what is wanted here.
			var users = Plugin.Instance!.UserManager.Users;
#pragma warning restore CS0618
			foreach (var user in users.OrderBy(u => u.Name, StringComparer.OrdinalIgnoreCase))
			{
				var policy = user.Policy;
				if (policy == null || policy.IsDisabled) continue;
				bool libraryAllowed = policy.EnableAllFolders || (policy.EnabledFolders ?? new string[0]).Any(ids.Contains);
				var excluded = policy.ExcludedSubFolders ?? new string[0];
				if (excluded.Any(e => !LaneValidator.IsAbsolute(e))) return null; // not a form we understand: say nothing
				bool hidden = excluded.Any(e => IsSameOrInside(path, e));
				(libraryAllowed && !hidden ? result.Can : result.Cannot).Add(user.Name);
			}
			return result;
		}
		catch (Exception e)
		{
			Plugin.Log("Who can see a folder could not be worked out: " + e.GetType().Name + " " + e.Message);
			return null;
		}
	}

	private static bool IsSameOrInside(string path, string parent)
	{
		var a = Normalise(path);
		var b = Normalise(parent);
		return b.Length > 0 && (string.Equals(a, b, StringComparison.OrdinalIgnoreCase) || a.StartsWith(b + "\\", StringComparison.OrdinalIgnoreCase));
	}

	private static string Normalise(string path) => (path ?? string.Empty).Trim().Replace('/', '\\').TrimEnd('\\');
}
