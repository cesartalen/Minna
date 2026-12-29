// Lays what comes from the other place in the notes, in the Perl that comes with Git. Git itself looks at all files first and writes them one
// after another, and what somebody saves in between is gone. Here each file has a second name while the new one takes its place in one
// step, and then it is seen whether the old one was what it should be. If not, it is put back. What was written is always in a file.
//
// `perl -e PUT <before> <after> <day>` in the notes folder. It says NUL between: "left" or "held" and a path that was not done, since somebody
// has written in it or a program holds it, and "copy" and the path of words that were laid beside. Without arguments it only looks after what
// an earlier one was ended in the middle of. No ' may be in it: it goes through a shell between two of them.
export const PUT = String.raw`
use strict; use Digest::MD5; use Fcntl ":flock"; use File::Path qw(mkpath rmtree); use File::Basename "dirname";
my ($from, $to, $day) = @ARGV; $day ||= "found again"; $| = 1; binmode STDOUT;
my $git = -d ".git" ? ".git" : do { my $d = qx(git rev-parse --git-dir); chomp $d; $d };
my ($old, $new, $n) = ("$git/minna-old", "$git/minna-new", 0);
sub say2 { print "$_[0]\0$_[1]\0" }
sub sum { open(my $f, "<", $_[0]) or return ""; binmode $f; my $d = Digest::MD5->new; eval { $d->addfile($f); 1 } or return ""; $d->hexdigest }
sub there { lstat $_[0]; -e _ || -l $_[0] }
sub git0 { open(my $f, "-|", "git", @_) or die "error: git: $!\n"; binmode $f; local $/ = "\0"; my @all = <$f>; chomp @all; close $f or die "error: git $_[0] failed\n"; @all }
sub key { my $s = $_[0]; utf8::decode($s); join "", map { my $u = uc; length $u == 1 ? $u : $_ } split //, $s }
# Words that have lost their place get one beside it.
sub beside {
  my ($file, $path) = @_; my ($dir, $name, $end) = $path =~ m{^(.*/)?([^/]*?)(\.[^./]*)?$}s; $dir //= ""; $end //= "";
  utf8::decode($name); $name = substr $name, 0, 190; utf8::encode($name); mkpath($dir) if $dir ne "";
  for (my $i = 1; $i < 1000; $i++) {
    my $copy = "$dir$name (written meanwhile, $day" . ($i > 1 ? ", $i" : "") . ")$end";
    next if there($copy);
    if (link($file, $copy) || (!there($copy) && rename($file, $copy))) { unlink $file; say2("copy", $copy); return 1 }
  }
  0
}
# Puts back what lies at $file. What is at its place now should be $sum, and is kept too if it is not.
sub back {
  my ($file, $path, $sum) = @_; my $was = "$file.2"; mkpath(dirname($path));
  if (link($file, $path)) { unlink $file; return }
  if ($sum && link($path, $was) && rename($file, $path)) { sum($was) eq $sum ? unlink $was : beside($was, $path); return }
  unlink $was; beside($file, $path);
}

open(my $lock, ">", "$git/minna-lock") or die "error: $git/minna-lock: $!\n";
flock($lock, LOCK_EX | LOCK_NB) or do { exit 0 unless $to; die "error: index.lock: another one is bringing the notes together\n" };
# What one that was ended left behind: the name says what it was. Is it something else, somebody had written in it.
if (opendir(my $d, $old)) {
  for my $one (sort grep { /^[0-9a-f]{32}-/ } readdir $d) {
    my ($sum) = $one =~ /^(.{32})/; my $path = do { open(my $f, "<", "$old/$one/path") or next; binmode $f; local $/; <$f> };
    for my $file ("$old/$one/file", "$old/$one/file.2") {
      next unless there($file); my $is = sum($file);
      if ($one =~ /m$/ && !there($path)) { back($file, $path, "") } # it was away for a moment
      elsif ($is eq sum($path) || ($is eq $sum && $file !~ /2$/)) { unlink $file }
      else { beside($file, $path) }
    }
    if (!there("$old/$one/file") && !there("$old/$one/file.2")) { unlink "$old/$one/path"; rmdir "$old/$one" }
  }
  closedir $d; rmdir $old;
}
rmtree($new) if -d $new;
exit 0 unless $to;

my (@gone, @more, @put); my @raw = git0("diff-tree", "-r", "-z", "--no-renames", $from, $to);
while (my ($how, $path) = splice @raw, 0, 2) {
  my (undef, $mode, undef, undef, $kind) = split / /, $how;
  next if $mode eq "160000" || $how =~ /^:160000/;
  $kind eq "D" ? push(@gone, $path) : $kind eq "A" ? push(@more, $path) : push(@put, $path);
}
# First what each is, and then what Git says of it: one that somebody writes in after that is another when it is moved.
my %sum = map { $_ => sum($_) } @gone, @put;
my %dirty = map { $_ => 1 } @gone || @put ? git0("diff", "--name-only", "-z", "--no-ext-diff", "--no-renames", "--ignore-submodules", $from, "--") : ();
{
  local $ENV{GIT_INDEX_FILE} = "$git/minna-index";
  system("git", "read-tree", $to) == 0 or die "error: it could not be read\n";
  open(my $f, "|-", "git", "checkout-index", "-q", "-f", "-z", "--stdin", "--prefix=$new/") or die "error: git: $!\n"; binmode $f;
  print $f "$_\0" for @more, @put; close $f or die "error: it could not be laid out, is the disk full?\n";
}
my %stays; if (@gone) { my %g = map { $_ => 1 } @gone, @more; $stays{key($_)} = 1 for grep { !$g{$_} } git0("ls-tree", "-r", "-z", "--name-only", $to) }

my @done;
# A second name for the old one, which tells what it should be.
sub aside {
  my ($path, $kind) = @_; my $at = "$old/$sum{$path}-" . $n++ . $kind; mkpath($at);
  open(my $f, ">", "$at/path") or die "error: $at: $!\n"; binmode $f; print $f $path; close $f or die "error: $at: $!\n";
  "$at/file"
}
sub clear { my $at = dirname($_[0]); unlink $_[0], "$at/path"; rmdir $at }
for my $path (@gone) {
  next if $stays{key($path)}; # the same file under a name with other capitals
  if (!there($path)) { next }
  if ($dirty{$path} || !$sum{$path} || sum($path) ne $sum{$path}) { say2("left", $path); next }
  my $at = aside($path, "");
  if (!rename($path, $at)) { clear($at); say2("held", $path); next }
  if (sum($at) ne $sum{$path}) { back($at, $path, ""); clear($at) if !there($at); say2("left", $path); next }
  push @done, [$path, $at]; my $dir = $path; while ($dir =~ s{/[^/]*$}{}) { rmdir $dir or last }
}
for my $path (@put) {
  my $sum = sum("$new/$path");
  if ($dirty{$path} || !$sum{$path} || sum($path) ne $sum{$path}) { say2(there($path) && !$sum{$path} ? "held" : "left", $path) unless $sum && sum($path) eq $sum; next }
  my $at = aside($path, "m");
  # Where a file cannot have two names it is away for a moment.
  if (!link($path, $at) && !rename($path, $at)) { clear($at); say2("held", $path); next }
  if (!rename("$new/$path", $path)) { back($at, $path, "") if !there($path); clear($at); say2("held", $path); next }
  if (sum($at) ne $sum{$path}) { back($at, $path, $sum); clear($at) if !there($at); say2("left", $path); next }
  push @done, [$path, $at];
}
for my $path (@more) {
  my $sum = sum("$new/$path"); my $dir = dirname($path);
  if (there($path)) { say2("left", $path) unless $sum && sum($path) eq $sum; next }
  eval { mkpath($dir); 1 } or do { say2("held", $path); next };
  # A link never takes the place of a file that somebody has just made.
  if (link("$new/$path", $path)) { unlink "$new/$path" } elsif (there($path)) { say2("left", $path) } elsif (!rename("$new/$path", $path)) { say2("held", $path) }
}
# Somebody who had one of the old ones open may have written in it after it was looked at.
select undef, undef, undef, 0.1 if @done;
for (@done) { my ($path, $at) = @$_; beside($at, $path) if sum($at) ne $sum{$path}; clear($at) }
rmtree($new) if -d $new;
rmdir $old;
`.trim();
