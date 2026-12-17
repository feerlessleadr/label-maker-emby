using System;
using System.IO;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using LabelMaker.Core.Inbox;
using LabelMaker.Core.Matching;
using LabelMaker.Core.Models;
using LabelMaker.Core.MusicBrainz;
using LabelMaker.Core.Pipeline;
using LabelMaker.Core.Review;
using LabelMaker.Core.Tags;
using Xunit;

namespace LabelMaker.Tests
{
    public class DestinationLaneTests
    {
        private static Lane TwoFolders() => new Lane
        {
            Id = "main", Name = "Main", InboxPath = @"D:\Inbox", LibraryPath = @"V:\Music", DefaultDestinationId = "music",
            Destinations = new[]
            {
                new Destination { Id = "music", Name = "Music", Path = @"V:\Music", LibraryName = "Music" },
                new Destination { Id = "kids", Name = "Kids Music", Path = @"V:\Kids Music", LibraryName = "Music" },
            },
        };

        [Fact]
        public void NoChoiceOrTheDefaultMeansTheLaneItself()
        {
            var lane = TwoFolders();
            Assert.True(lane.TryForDestination(string.Empty, out var a));
            Assert.Same(lane, a);
            Assert.True(lane.TryForDestination("music", out var b));
            Assert.Same(lane, b);
        }

        [Fact]
        public void AnotherDestinationSwapsOnlyTheLibraryFolder()
        {
            var lane = TwoFolders();
            Assert.True(lane.TryForDestination("kids", out var kids));
            Assert.Equal(@"V:\Kids Music", kids.LibraryPath);
            Assert.Equal(lane.InboxPath, kids.InboxPath);
            Assert.Equal(lane.Id, kids.Id);
            Assert.Equal(@"V:\Music", lane.LibraryPath);
        }

        [Fact]
        public void AnUnknownDestinationIsRefusedNeverReplacedByTheDefault()
        {
            Assert.False(TwoFolders().TryForDestination("gone", out _));
        }

        [Fact]
        public void AFolderOfTheSameNameInAnotherDestinationIsFound()
        {
            var lane = TwoFolders();
            var found = lane.OtherDestinationsHolding(@"Green Day\Insomniac", p => p.StartsWith(@"V:\Kids Music"));
            Assert.Equal(new[] { "Kids Music" }, found);
            Assert.Empty(lane.OtherDestinationsHolding(@"Green Day\Insomniac", _ => false));
        }

        [Fact]
        public void TheDefaultDestinationIsFoundByIdOrByFolder()
        {
            var lane = TwoFolders();
            Assert.Equal("music", lane.DefaultDestination!.Id);
            lane.DefaultDestinationId = string.Empty;
            Assert.Equal("music", lane.DefaultDestination!.Id);
        }
    }

    public class DestinationValidatorTests
    {
        private static Lane Lane(string defaultId = "music") => new Lane { Id = "main", Name = "Main", InboxPath = @"E:\Downloads\Music", LibraryPath = @"V:\Music", DefaultDestinationId = defaultId };

        private static Destination D(string id, string name, string path) => new Destination { Id = id, Name = name, Path = path };

        [Fact]
        public void AGoodListHasNoIssues()
        {
            var issues = LaneValidator.ValidateDestinations(new[] { D("music", "Music", @"V:\Music"), D("kids", "Kids Music", @"V:\Kids Music") }, new[] { Lane() });
            Assert.Empty(issues);
        }

        [Fact]
        public void NamesFoldersAndIdsMustBeUnique()
        {
            var issues = LaneValidator.ValidateDestinations(new[] { D("a", "Music", @"V:\Music"), D("b", "music", @"V:\Other"), D("c", "Third", @"v:\music\") }, new[] { Lane("a") });
            Assert.Contains(issues, i => i.Code == "DuplicateDestinationName");
            Assert.Contains(issues, i => i.Code == "DuplicateDestinationPath");
            var ids = LaneValidator.ValidateDestinations(new[] { D("a", "One", @"V:\One"), D("A", "Two", @"V:\Two") }, new[] { Lane("a") });
            Assert.Contains(ids, i => i.Code == "DuplicateDestinationId");
        }

        [Fact]
        public void AFolderMustBeAFullPathAndNotTheInbox()
        {
            var issues = LaneValidator.ValidateDestinations(new[] { D("a", "Relative", @"Music"), D("b", "Inbox", @"E:\Downloads\Music\Done") }, new[] { Lane("a") });
            Assert.Contains(issues, i => i.Code == "NotAbsolute");
            Assert.Contains(issues, i => i.Code == "InboxIsLibrary");
        }

        [Fact]
        public void ALaneMayNotDefaultToADestinationThatIsGone()
        {
            var issues = LaneValidator.ValidateDestinations(new[] { D("music", "Music", @"V:\Music") }, new[] { Lane("deleted") });
            Assert.Contains(issues, i => i.Code == "NoSuchDestination" && i.LaneId == "main");
        }
    }

    public class DestinationReviewTests
    {
        private static readonly DateTime Now = new DateTime(2026, 12, 16, 12, 0, 0, DateTimeKind.Utc);

        private static ReleaseInfo Insomniac() => MusicBrainzClient.ParseRelease(File.ReadAllText(TestFiles.Fixture("mb-release-insomniac-2021.json")));

        private static FakeMusicBrainz Searchable() => new FakeMusicBrainz
        {
            Lookup = Insomniac(),
            Groups = new[] { new ReleaseGroupHit { Id = "g1", Title = "Insomniac", ArtistCredit = "Green Day", PrimaryType = "Album", Score = 100 } },
            Browse = new[] { Insomniac() },
        };

        /// <summary>The sandbox lane files into "Library" by default and can also file into a second folder, "kids".</summary>
        private static string AddKids(InboxSandbox s)
        {
            var kids = Path.Combine(s.Root, "kids");
            Directory.CreateDirectory(kids);
            s.Lane.DefaultDestinationId = "music";
            s.Lane.Destinations = new[]
            {
                new Destination { Id = "music", Name = "Music", Path = s.Library },
                new Destination { Id = "kids", Name = "Kids Music", Path = kids },
            };
            return kids;
        }

        private static ReviewService Service(InboxSandbox s, QueueStore store) =>
            new ReviewService(Searchable(), new RealFileOps(), new JournalStore(s.Journals), store, () => new[] { s.Lane },
                new MatchSettings(), new PlannerOptions(), new TagWriteOptions(), () => Now);

        private static QueueItem Enqueue(InboxSandbox s, QueueStore store)
        {
            s.AddTrack(@"Albums\Green Day\Insomniac", "02 - Brat.mp3", "Brat", 2);
            s.AddTrack(@"Albums\Green Day\Insomniac", "07 - 86.mp3", "86", 7);
            var unit = Assert.Single(new InboxScanner().Scan(s.Lane, new RealFileOps()));
            var item = new QueueItem
            {
                Id = unit.Id, LaneId = s.Lane.Id, Folder = unit.Folder, RelativeFolder = unit.RelativeFolder, Kind = unit.Kind,
                FileCount = unit.Files.Count, State = QueueState.NeedsReview, Fingerprint = unit.Fingerprint, FirstSeenUtc = Now,
            };
            store.Save(item);
            return item;
        }

        private static int Mp3s(string folder) => Directory.Exists(folder) ? Directory.EnumerateFiles(folder, "*.mp3", SearchOption.AllDirectories).Count() : 0;

        [Fact]
        public async Task ApplyingWithADestinationFilesThereAndRemembersTheChoice()
        {
            using var s = new InboxSandbox();
            var kids = AddKids(s);
            var store = new QueueStore(s.QueuePath);
            var item = Enqueue(s, store);

            var result = await Service(s, store).ApplyAsync(item.Id, Insomniac().Id, null, default, DuplicatePolicy.Refuse, "kids");

            Assert.True(result.Success, result.Message);
            Assert.Equal(2, Mp3s(kids));
            Assert.Equal(0, Mp3s(s.Library));
            Assert.Equal("kids", store.Get(item.Id)!.DestinationId);
        }

        [Fact]
        public async Task WithoutADestinationTheLaneDefaultIsUsed()
        {
            using var s = new InboxSandbox();
            var kids = AddKids(s);
            var store = new QueueStore(s.QueuePath);
            var item = Enqueue(s, store);

            var result = await Service(s, store).ApplyAsync(item.Id, Insomniac().Id, null);

            Assert.True(result.Success, result.Message);
            Assert.Equal(2, Mp3s(s.Library));
            Assert.Equal(0, Mp3s(kids));
        }

        [Fact]
        public async Task ThePreviewShowsTheChosenFolderAndChangesNothing()
        {
            using var s = new InboxSandbox();
            var kids = AddKids(s);
            var store = new QueueStore(s.QueuePath);
            var item = Enqueue(s, store);

            var preview = await Service(s, store).PreviewAsync(item.Id, Insomniac().Id, null, default, DuplicatePolicy.Refuse, "kids");

            Assert.True(preview.Success, preview.Message);
            Assert.True(preview.CanApply);
            Assert.Equal(0, Mp3s(kids));
            Assert.Equal(string.Empty, store.Get(item.Id)!.DestinationId);
        }

        [Fact]
        public async Task AnUnknownDestinationIsRefusedAndNothingMoves()
        {
            using var s = new InboxSandbox();
            AddKids(s);
            var store = new QueueStore(s.QueuePath);
            var item = Enqueue(s, store);

            var result = await Service(s, store).ApplyAsync(item.Id, Insomniac().Id, null, default, DuplicatePolicy.Refuse, "nowhere");

            Assert.False(result.Success);
            Assert.Contains("destination", result.Message);
            Assert.Equal(0, Mp3s(s.Library));
        }

        [Fact]
        public async Task ThePreviewWarnsWhenTheAlbumFolderIsAlreadyInAnotherDestination()
        {
            using var s = new InboxSandbox();
            var kids = AddKids(s);
            Directory.CreateDirectory(Path.Combine(kids, "Green Day", "Insomniac"));
            var store = new QueueStore(s.QueuePath);
            var item = Enqueue(s, store);

            var preview = await Service(s, store).PreviewAsync(item.Id, Insomniac().Id, null);

            Assert.True(preview.Success, preview.Message);
            Assert.Contains(preview.Notes, n => n.Contains("Kids Music") && n.Contains("already exists"));
        }

        [Fact]
        public void ChoosingADestinationMovesNothingAndIsRemembered()
        {
            using var s = new InboxSandbox();
            var kids = AddKids(s);
            var store = new QueueStore(s.QueuePath);
            var item = Enqueue(s, store);

            var result = Service(s, store).SetDestination(item.Id, "kids");

            Assert.True(result.Success, result.Message);
            Assert.Equal("kids", store.Get(item.Id)!.DestinationId);
            Assert.Equal(2, Directory.EnumerateFiles(s.Inbox, "*.mp3", SearchOption.AllDirectories).Count());
            Assert.Equal(0, Mp3s(kids));
            Assert.True(Service(s, store).SetDestination(item.Id, string.Empty).Success);
            Assert.Equal(string.Empty, store.Get(item.Id)!.DestinationId);
            Assert.False(Service(s, store).SetDestination(item.Id, "nowhere").Success);
        }
    }

    public class DestinationWorkerTests
    {
        private static readonly DateTime Start = new DateTime(2026, 12, 16, 12, 0, 0, DateTimeKind.Utc);

        private sealed class Clock
        {
            public DateTime Now = Start;
            public DateTime Get() => Now;
        }

        private static FakeMusicBrainz Searchable() => new FakeMusicBrainz
        {
            Groups = new[] { new ReleaseGroupHit { Id = "g1", Title = "Insomniac", ArtistCredit = "Green Day", PrimaryType = "Album", Score = 100 } },
            Browse = new[] { MusicBrainzClient.ParseRelease(File.ReadAllText(TestFiles.Fixture("mb-release-insomniac-2021.json"))) },
        };

        private static string Setup(InboxSandbox s)
        {
            var kids = Path.Combine(s.Root, "kids");
            Directory.CreateDirectory(kids);
            s.Lane.DefaultDestinationId = "music";
            s.Lane.Destinations = new[]
            {
                new Destination { Id = "music", Name = "Music", Path = s.Library },
                new Destination { Id = "kids", Name = "Kids Music", Path = kids },
            };
            s.AddTrack(@"Albums\Green Day\Insomniac", "02 - Brat.mp3", "Brat", 2);
            s.AddTrack(@"Albums\Green Day\Insomniac", "07 - 86.mp3", "86", 7);
            return kids;
        }

        private static InboxWorker Worker(InboxSandbox s, Clock clock, QueueStore store)
        {
            var ops = new RealFileOps();
            var processor = new AlbumProcessor(Searchable(), ops, new JournalStore(s.Journals), new MatchSettings(), new PlannerOptions(), new TagWriteOptions());
            return new InboxWorker(() => new[] { s.Lane }, ops, store, processor, new WorkerOptions { DryRun = false }, clock.Get);
        }

        private static int Mp3s(string folder) => Directory.Exists(folder) ? Directory.EnumerateFiles(folder, "*.mp3", SearchOption.AllDirectories).Count() : 0;

        /// <summary>The first pass queues the album; the second, a minute later, handles it.</summary>
        private static async Task RunBoth(InboxWorker worker, Clock clock, QueueStore store, Action<QueueItem>? beforeSecond = null)
        {
            await worker.RunPassAsync(CancellationToken.None);
            beforeSecond?.Invoke(store.All().Single());
            clock.Now = Start.AddSeconds(61);
            await worker.RunPassAsync(CancellationToken.None);
        }

        [Fact]
        public async Task AnAlbumWithAChosenDestinationIsFiledThereByItself()
        {
            using var s = new InboxSandbox();
            var kids = Setup(s);
            var clock = new Clock();
            var store = new QueueStore(s.QueuePath);

            await RunBoth(Worker(s, clock, store), clock, store, item => { item.DestinationId = "kids"; store.Save(item); });

            Assert.Equal(QueueState.Done, store.All().Single().State);
            Assert.Equal(2, Mp3s(kids));
            Assert.Equal(0, Mp3s(s.Library));
        }

        [Fact]
        public async Task AChosenDestinationThatWasRemovedSendsTheAlbumToReviewNotToTheDefault()
        {
            using var s = new InboxSandbox();
            Setup(s);
            var clock = new Clock();
            var store = new QueueStore(s.QueuePath);

            await RunBoth(Worker(s, clock, store), clock, store, item => { item.DestinationId = "deleted"; store.Save(item); });

            var item2 = store.All().Single();
            Assert.Equal(QueueState.NeedsReview, item2.State);
            Assert.Contains("no longer exists", item2.Reason);
            Assert.Equal(0, Mp3s(s.Library));
        }

        [Fact]
        public async Task AnAlbumThatAlreadyHasAFolderInAnotherDestinationWaitsForAPerson()
        {
            using var s = new InboxSandbox();
            var kids = Setup(s);
            Directory.CreateDirectory(Path.Combine(kids, "Green Day", "Insomniac"));
            var clock = new Clock();
            var store = new QueueStore(s.QueuePath);

            await RunBoth(Worker(s, clock, store), clock, store);

            var item = store.All().Single();
            Assert.Equal(QueueState.NeedsReview, item.State);
            Assert.Contains("Kids Music", item.Reason);
            Assert.Equal(0, Mp3s(s.Library));
        }
    }
}
