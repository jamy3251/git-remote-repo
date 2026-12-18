#include "Rules/LLRaid.h"

const TCHAR* FLLRaid::Name(ELLSpider S)
{
	switch (S) { case ELLSpider::Bound: return TEXT("bound"); case ELLSpider::Fled: return TEXT("fled"); default: return TEXT("loose"); }
}

const TCHAR* FLLRaid::Name(ELLPorter P)
{
	switch (P)
	{
	case ELLPorter::WithMe: return TEXT("with_me");
	case ELLPorter::WithBoran: return TEXT("with_boran");
	case ELLPorter::Safe: return TEXT("safe");
	case ELLPorter::Faded: return TEXT("faded");
	default: return TEXT("out");
	}
}

bool FLLRaid::Hook()
{
	if (bOver || Spider != ELLSpider::Loose || Stopped >= Wheels) return false;
	++Stopped;
	Log(TEXT("hook"), FString::FromInt(Stopped));
	if (Stopped == BellsAt && !bBells) { bBells = true; BellLeft = BellFor; Log(TEXT("bells")); }
	if (Stopped == Wheels) { Spider = ELLSpider::Bound; Log(TEXT("spider"), Name(Spider)); }
	return true;
}

bool FLLRaid::Flee()
{
	if (bOver || Spider != ELLSpider::Loose) return false;
	Spider = ELLSpider::Fled;
	Log(TEXT("spider"), Name(Spider));
	return true;
}

void FLLRaid::Tick(float Dt)
{
	if (bOver || !bBells || BellLeft <= 0) return;
	BellLeft -= Dt;
	if (BellLeft <= 0) FadeOut();
}

void FLLRaid::FadeOut()
{
	BellLeft = 0;
	// 보란이 이미 그쪽으로 걷고 있으면 소리가 끊겨도 자리를 안다
	for (int32 i = 0; i < Porters.Num(); ++i)
		if (Porters[i].State == ELLPorter::Out && Boran != i) { Porters[i].State = ELLPorter::Faded; Log(TEXT("porter"), Porters[i].Who + TEXT(":faded")); }
}

bool FLLRaid::Send(int32 I)
{
	if (bOver || !BellsOn() || !BoranFree() || !Porters.IsValidIndex(I) || Porters[I].State != ELLPorter::Out) return false;
	Boran = I;
	Log(TEXT("send"), Porters[I].Who);
	return true;
}

bool FLLRaid::Recall()
{
	if (Boran < 0 || Porters[Boran].State != ELLPorter::Out) return false;
	Log(TEXT("recall"), Porters[Boran].Who);
	Boran = -1;
	if (!BellsOn()) FadeOut();
	return true;
}

bool FLLRaid::Reach(int32 I, bool bBoran)
{
	if (bOver || !Porters.IsValidIndex(I) || Porters[I].State != ELLPorter::Out) return false;
	if (bBoran != (Boran == I)) return false;            // 보란은 보낸 곳에만 간다
	if (!bBoran && !BellsOn()) return false;             // 소리가 끊긴 뒤에는 찾을 수 없다
	Porters[I].State = bBoran ? ELLPorter::WithBoran : ELLPorter::WithMe;
	Porters[I].bByBoran = bBoran;
	Log(TEXT("porter"), Porters[I].Who + (bBoran ? TEXT(":boran") : TEXT(":me")));
	return true;
}

bool FLLRaid::Settle(int32 I)
{
	if (!Porters.IsValidIndex(I) || (Porters[I].State != ELLPorter::WithMe && Porters[I].State != ELLPorter::WithBoran)) return false;
	Porters[I].State = ELLPorter::Safe;
	if (Boran == I) Boran = -1;
	Log(TEXT("porter"), Porters[I].Who + TEXT(":safe"));
	return true;
}

void FLLRaid::Hit(bool bBlocked)
{
	if (bBlocked) ++BoranHits; else ++Knocks;
	Log(TEXT("hit"), bBlocked ? TEXT("boran") : TEXT("me"));
}

void FLLRaid::Home()
{
	if (bOver) return;
	// 따라온 사람은 주점까지 같이 왔다. 보란이 맡은 사람은 보란이 마저 데려온다.
	for (int32 i = 0; i < Porters.Num(); ++i)
		if (Porters[i].State == ELLPorter::WithMe || Porters[i].State == ELLPorter::WithBoran || (Porters[i].State == ELLPorter::Out && Boran == i))
		{
			Porters[i].bByBoran |= Porters[i].State != ELLPorter::WithMe;
			Porters[i].State = ELLPorter::Safe;
			Log(TEXT("porter"), Porters[i].Who + TEXT(":safe"));
		}
	Boran = -1;
	FadeOut();
	bOver = true;
	Log(TEXT("raid_end"), Summary());
}

void FLLRaid::Fall()
{
	if (bOver) return;
	// 나를 업어 온 사람은 손이 둘뿐이다. 내 뒤를 따르던 사람은 거기 남는다.
	for (FPorter& P : Porters) if (P.State == ELLPorter::WithMe) { P.State = ELLPorter::Faded; Log(TEXT("porter"), P.Who + TEXT(":faded")); }
	Log(TEXT("fall"));
	Home();
}

bool FLLRaid::IsSafe(const FString& Who) const
{
	for (const FPorter& P : Porters) if (P.Who == Who) return P.State == ELLPorter::Safe;
	return false;
}

int32 FLLRaid::SavedCount() const
{
	int32 N = 0;
	for (const FPorter& P : Porters) N += P.State == ELLPorter::Safe;
	return N;
}

FString FLLRaid::Summary() const
{
	FString S = FString::Printf(TEXT("spider=%s wheels=%d knocks=%d boran_hits=%d"), Name(Spider), Stopped, Knocks, BoranHits);
	for (const FPorter& P : Porters) S += FString::Printf(TEXT(" %s=%s%s"), *P.Who, Name(P.State), P.bByBoran ? TEXT("(boran)") : TEXT(""));
	return S;
}
